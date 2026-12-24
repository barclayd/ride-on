import { z } from 'zod';
import type { MonthlyTemperature } from '../climate/apple-temperature.ts';
import { monthlyClimateAt } from '../climate/seasonal.ts';
import { haversineKm } from '../geo.ts';
import {
  type Cell,
  type Coordinate,
  coordinate,
  DAY,
  dateKey,
} from '../ground/contracts.ts';
import { cellFor } from '../ground/spatial.ts';
import type { Route } from '../routes/model.ts';
import {
  parseAppleWeatherConfig,
  requestAppleMonths,
  signAppleWeather,
} from './apple-weather.ts';
import type { ForecastCache } from './cache.ts';
import { readBoundedJson } from './http.ts';

const temperature = z.number().min(-100).max(70);
const statistics = z.object({
  // WeatherKit v2 uses Unix seconds. Pin the baseline used by the scoring model.
  baselineStart: z.literal(0),
  metadata: coordinate.extend({
    readTime: z.number().int(),
    expireTime: z.number().int(),
    temporarilyUnavailable: z.literal(false),
  }),
  months: z
    .array(
      z.object({
        month: z.number().int().min(1).max(12),
        temperature: z.object({ min: temperature, max: temperature }),
      }),
    )
    .length(12),
});

export const parseTemperatureStatistics = (
  raw: unknown,
  cell: Cell,
  now: number,
): MonthlyTemperature | null => {
  const { data } = statistics.safeParse(raw);
  if (!data) return null;
  const { latitude, longitude, readTime, expireTime } = data.metadata;
  const expiresAt = Math.min(expireTime * 1000, readTime * 1000 + DAY);
  if (
    expireTime <= readTime ||
    expiresAt <= now ||
    readTime * 1000 > now + 60_000 ||
    haversineKm([latitude, longitude], [cell.latitude, cell.longitude]) > 1
  )
    return null;
  const months = data.months.sort((a, b) => a.month - b.month);
  if (
    months.some(
      (row, i) =>
        row.month !== i + 1 || row.temperature.min > row.temperature.max,
    )
  )
    return null;
  return {
    maximumC: months.map((row) => row.temperature.max),
    minimumC: months.map((row) => row.temperature.min),
    expiresAt,
  };
};

type Options = {
  config: string | undefined;
  cache: ForecastCache;
  db: D1Database;
  signal: AbortSignal;
  now: () => Date;
};

// Shared with the recent-history lattice. Reserve starts first, then favour
// cells covering the greatest riding distance in large comparisons.
const cellsFor = (routes: readonly Route[]) => {
  const cells = new Map<string, { cell: Cell; distance: number }>();
  const add = (point: Coordinate, length: number) => {
    if (monthlyClimateAt(point)) return;
    const cell = cellFor(point);
    const entry = cells.get(cell.id) ?? { cell, distance: 0 };
    entry.distance += length;
    cells.set(cell.id, entry);
  };
  for (const route of routes) {
    const start = route.weatherLocations[0];
    if (start) add(start.coordinate, Infinity);
    for (const leg of route.legs) add(leg.coordinate, leg.toM - leg.fromM);
  }
  return [...cells.values()]
    .sort(
      (a, b) => b.distance - a.distance || a.cell.id.localeCompare(b.cell.id),
    )
    .slice(0, 64);
};

export const loadTemperatureStatistics = async (
  routes: readonly Route[],
  { config, cache, db, signal, now }: Options,
) => {
  const result = new Map<string, MonthlyTemperature>();
  const credentials = parseAppleWeatherConfig(config);
  if (!credentials) return result;
  const queue = cellsFor(routes);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let token: Promise<string> | undefined;
  let stopped = false;

  const load = async (cell: Cell) => {
    const key = `temperature-statistics:v1:${cell.id}`;
    try {
      const cached = await cache.get(key);
      if (cached) {
        const parsed = parseTemperatureStatistics(
          JSON.parse(cached),
          cell,
          now().getTime(),
        );
        if (parsed) return parsed;
      }
    } catch {
      // Malformed or unavailable KV entries are misses.
    }
    if (stopped || deadline.aborted) return null;
    token ??= signAppleWeather(credentials, now());
    const signature = await token;
    const reserved = await db
      .prepare(
        'INSERT INTO temperature_statistics_usage (date, attempts) VALUES (?, 1) ON CONFLICT(date) DO UPDATE SET attempts = attempts + 1 WHERE attempts < 1000 RETURNING attempts',
      )
      .bind(dateKey(now().getTime()))
      .first();
    if (!reserved) stopped = true;
    if (stopped || deadline.aborted) return null;
    const response = await requestAppleMonths(cell, signature, deadline);
    if (!response.ok) {
      if ([401, 403, 429].includes(response.status)) stopped = true;
      await response.body?.cancel();
      return null;
    }
    const raw = await readBoundedJson(response, 16_384);
    const parsed = parseTemperatureStatistics(raw, cell, now().getTime());
    if (!parsed) return null;
    const ttl = Math.min(
      DAY / 1000,
      Math.floor((parsed.expiresAt - now().getTime()) / 1000),
    );
    if (ttl >= 60)
      await cache.put(key, JSON.stringify(raw), ttl).catch(() => {});
    return parsed;
  };
  const run = async () => {
    for (
      let item = queue.shift();
      item && !deadline.aborted;
      item = queue.shift()
    ) {
      const stats = await load(item.cell).catch(() => null);
      if (stats) result.set(item.cell.id, stats);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, run));
  return result;
};
