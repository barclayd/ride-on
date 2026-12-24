import { z } from 'zod';
import { monthlyClimateAt } from '../climate/seasonal.ts';
import { type Cell, dateKey, HOUR } from '../ground/contracts.ts';
import { cellFor } from '../ground/spatial.ts';
import {
  type AdaptiveEvidence,
  HISTORY_DAYS,
  recentTemperature,
} from '../recommendations/adaptive-temperature.ts';
import { localDate } from '../recommendations/planning.ts';
import type { Route } from '../routes/model.ts';
import {
  parseAppleHours,
  parseAppleWeatherConfig,
  requestAppleHours,
  signAppleWeather,
} from './apple-weather.ts';
import type { ForecastCache } from './cache.ts';
import { readBoundedJson } from './http.ts';
import { loadTemperatureStatistics } from './temperature-statistics.ts';

const temperature = z.number().min(-100).max(70);
const summary = z.object({
  means: z.array(temperature).length(HISTORY_DAYS),
  retrievedAt: z.number().int(),
  expiresAt: z.number().int(),
});
type Summary = z.infer<typeof summary>;
type Failure = Extract<AdaptiveEvidence, { status: 'unavailable' }>;
const unavailable = (reason: Failure['reason']): Failure => ({
  status: 'unavailable',
  reason,
});
const iso = (ms: number) => new Date(ms).toISOString();

// Use complete local calendar days only, even for searches many days ahead.
// Select hourly samples in [09:00,17:00) in the planning zone, including DST
// transitions and non-integral UTC offsets.
export const daytimeHistoryWindow = (now: Date, timeZone: string) => {
  const today = localDate(now, timeZone);
  const days = Array.from({ length: HISTORY_DAYS }, (_, i) => {
    const date = today.subtract({ days: i + 1 });
    const start = date.toZonedDateTime({
      timeZone,
      plainTime: '09:00',
    }).epochMilliseconds;
    return { date: date.toString(), start: Math.ceil(start / HOUR) * HOUR };
  });
  return {
    today: today.toString(),
    days,
    midnight: today.add({ days: 1 }).toZonedDateTime(timeZone)
      .epochMilliseconds,
  };
};

type Options = {
  config: string | undefined;
  timeZone: string;
  cache: ForecastCache;
  db: D1Database;
  signal: AbortSignal;
  now: () => Date;
  startedAt: Date;
};

export const loadSeasonalTemperature = async (
  routes: readonly Route[],
  options: Options,
) => {
  const { config, timeZone, cache, db, signal, now, startedAt } = options;
  const statistics = await loadTemperatureStatistics(routes, options);
  const credentials = parseAppleWeatherConfig(config);
  const { today, days, midnight } = daytimeHistoryWindow(startedAt, timeZone);
  const fromDate = days.at(-1)?.date;
  const throughDate = days[0]?.date;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let signature: Promise<string> | undefined;
  let stop: Failure | undefined;
  const load = async (cell: Cell): Promise<Summary | Failure> => {
    if (!credentials) return unavailable('provider-unavailable');
    const key = `temperature-history:v1:${cell.id}:${timeZone}:${today}`;
    try {
      const { data } = summary.safeParse(
        JSON.parse((await cache.get(key)) ?? 'null'),
      );
      const at = now().getTime();
      if (
        data &&
        data.retrievedAt <= at &&
        at < data.expiresAt &&
        data.expiresAt <= Math.min(midnight, data.retrievedAt + HOUR)
      )
        return data;
    } catch {
      /* Treat unreadable cache entries as misses. */
    }

    const means: number[] = [];
    let expiresAt = midnight;
    let retrievedAt = Infinity;
    // Two seven-day blocks stay below Apple's 240-hour limit.
    for (let i = 0; i < days.length; i += 7) {
      const week = days.slice(i, i + 7);
      const first = week.at(-1);
      const last = week[0];
      if (stop) return stop;
      if (!first || !last || deadline.aborted)
        return unavailable('provider-unavailable');
      signature ??= signAppleWeather(credentials, now());
      const token = await signature;
      const reserved = await db
        .prepare(
          'INSERT INTO temperature_history_usage (date, attempts) VALUES (?, 1) ON CONFLICT(date) DO UPDATE SET attempts = attempts + 1 WHERE attempts < 2000 RETURNING attempts',
        )
        .bind(dateKey(now().getTime()))
        .first();
      if (!reserved) stop = unavailable('budget-exhausted');
      if (stop) return stop;
      if (deadline.aborted) return unavailable('provider-unavailable');
      const response = await requestAppleHours(
        cell,
        { start: iso(first.start), end: iso(last.start + 8 * HOUR) },
        token,
        deadline,
      );
      if (!response.ok) {
        if ([401, 403, 429].includes(response.status))
          stop = unavailable(
            response.status === 429 ? 'rate-limited' : 'provider-unavailable',
          );
        await response.body?.cancel();
        return stop ?? unavailable('provider-unavailable');
      }
      const raw = await readBoundedJson(response);
      const at = now().getTime();
      const parsed = parseAppleHours(
        raw,
        { id: cell.id, coordinate: cell },
        2000,
        iso(at),
      );
      if (parsed.status !== 'valid') return unavailable('missing-history');
      retrievedAt = Math.min(retrievedAt, at);
      expiresAt = Math.min(
        expiresAt,
        Date.parse(parsed.metadata.expireTime),
        at + HOUR,
      );
      const rows = new Map(
        parsed.rows.map((row) => [
          Date.parse(row.forecastStart),
          row.temperature,
        ]),
      );
      for (const day of week) {
        let total = 0;
        for (let hour = 0; hour < 8; hour++) {
          const { data } = temperature.safeParse(
            rows.get(day.start + hour * HOUR),
          );
          if (data === undefined) return unavailable('missing-history');
          total += data;
        }
        means.push(total / 8);
      }
    }
    const result = { means, retrievedAt, expiresAt };
    const ttl = Math.floor((expiresAt - now().getTime()) / 1000);
    if (ttl >= 60)
      await cache.put(key, JSON.stringify(result), ttl).catch(() => {});
    return result;
  };

  // Nearby starts share one lookup across every route, date and departure.
  const byCell = new Map<string, Promise<Summary | Failure>>();
  const queue = [...routes];
  const result: Record<string, AdaptiveEvidence> = {};
  const run = async () => {
    for (let route = queue.shift(); route; route = queue.shift()) {
      const start = route.weatherLocations[0]?.coordinate;
      const monthly =
        start &&
        (monthlyClimateAt(start) ??
          statistics.get(cellFor(start).id)?.maximumC);
      if (!start || !monthly) {
        result[route.id] = unavailable('missing-climate');
        continue;
      }
      const cell = cellFor(start);
      const task =
        byCell.get(cell.id) ??
        load(cell).catch(() => unavailable('provider-unavailable'));
      byCell.set(cell.id, task);
      const block = await task;
      if ('status' in block) {
        result[route.id] = block;
        continue;
      }
      const recent = recentTemperature(block.means, monthly, today);
      result[route.id] =
        recent && fromDate && throughDate
          ? {
              status: 'complete',
              ...recent,
              fromDate,
              throughDate,
              retrievedAt: iso(block.retrievedAt),
              refreshAt: iso(block.expiresAt),
            }
          : unavailable('missing-history');
    }
  };
  await Promise.all(Array.from({ length: 4 }, run));
  const checkedAt = now().getTime();
  for (const [id, value] of statistics)
    if (value.expiresAt <= checkedAt) statistics.delete(id);
  for (const route of routes) {
    const start = route.weatherLocations[0]?.coordinate;
    const value = result[route.id];
    if (value?.status !== 'complete') continue;
    if (
      !start ||
      (!monthlyClimateAt(start) && !statistics.has(cellFor(start).id))
    )
      result[route.id] = unavailable('missing-climate');
    else if (value.refreshAt <= iso(checkedAt))
      result[route.id] = unavailable('missing-history');
  }
  return { temperatureHistory: result, monthly: statistics };
};
