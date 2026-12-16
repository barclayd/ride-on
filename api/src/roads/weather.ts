import { z } from 'zod';
import { type Cell, dateKey, HOUR, hourFloor } from '../ground/contracts.ts';
import {
  parseAppleHours,
  parseAppleWeatherConfig,
  requestAppleHours,
  signAppleWeather,
} from '../weather/apple-weather.ts';
import type { ForecastCache } from '../weather/cache.ts';
import { readBoundedJson } from '../weather/http.ts';
import { utcInstant } from '../weather/validation.ts';
import type { planRoadSamples } from './sampling.ts';

const fraction = z.number().min(0).max(1);
const hour = z.object({
  forecastStart: utcInstant,
  temperature: z.number().min(-100).max(70),
  temperatureDewPoint: z.number().min(-110).max(70),
  humidity: fraction,
  cloudCover: fraction,
  windSpeed: z.number().min(0).max(500),
  precipitationAmount: z.number().min(0).max(500),
  precipitationType: z.enum([
    'clear',
    'precipitation',
    'rain',
    'snow',
    'sleet',
    'hail',
    'mixed',
  ]),
  conditionCode: z.string().min(1).max(64),
});
export type RoadHour = z.infer<typeof hour>;
const blockSchema = z.object({
  retrievedAt: z.number().int(),
  expiresAt: z.number().int(),
  hours: z.array(hour).max(240),
});
type Block = z.infer<typeof blockSchema>;
export type RoadWeather = {
  hours: Map<number, RoadHour>;
  retrievedAt: number;
  expiresAt: number;
  failure?: string;
};
export const ROAD_HISTORY = 72;
export const TRACK_HISTORY = 28 * 24;
export const ROAD_FORECAST = 7 * 24;

type Options = {
  config: string | undefined;
  cache: ForecastCache;
  db: D1Database;
  signal: AbortSignal;
  now: () => Date;
  startedAt: number;
  latestArrival: number;
};

// Only a transient, versioned performance cache. Do not put historical Apple
// responses into the ground evidence archive or keep them past expiry.
const contiguous = (
  hours: RoadHour[],
  start: number,
  end: number,
  allowShort: boolean,
) =>
  hours.length > 0 &&
  (allowShort
    ? hours.length <= (end - start) / HOUR
    : hours.length === (end - start) / HOUR) &&
  hours.every((row, i) => Date.parse(row.forecastStart) === start + i * HOUR);

const cachedBlock = async (
  cache: ForecastCache,
  key: string,
  start: number,
  end: number,
  allowShort: boolean,
  now: number,
) => {
  try {
    const raw = await cache.get(key);
    if (!raw) return;
    const { data } = blockSchema.safeParse(JSON.parse(raw));
    if (
      data &&
      data.retrievedAt <= now &&
      now < data.expiresAt &&
      data.expiresAt <= data.retrievedAt + HOUR &&
      contiguous(data.hours, start, end, allowShort)
    )
      return data;
  } catch {
    /* A cache outage cannot invalidate ride weather. */
  }
};

const reserve = async (db: D1Database, now: number) =>
  db
    .prepare(
      'INSERT INTO road_weather_usage (date, attempts) VALUES (?, 1) ON CONFLICT(date) DO UPDATE SET attempts = attempts + 1 WHERE attempts < 4000 RETURNING attempts',
    )
    .bind(dateKey(now))
    .first();

export const loadRoadWeather = async (
  cells: ReturnType<typeof planRoadSamples>['cells'],
  { config, cache, db, signal, now, startedAt, latestArrival }: Options,
) => {
  const at = hourFloor(startedAt);
  const credentials = parseAppleWeatherConfig(config);
  const results = new Map<string, RoadWeather>();
  if (!credentials || !cells.length) return results;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  let terminal: string | undefined;
  let signature: Promise<string> | undefined;
  const load = async (
    cell: Cell,
    from: number,
    to: number,
  ): Promise<Block | undefined> => {
    const start = at + from * HOUR;
    const end = at + to * HOUR;
    const key = `road-weather:v1:${cell.id}:${start}:${end}`;
    // Apple's final forecast block often stops before the requested tenth day.
    // Cache a valid prefix without padding the missing hours.
    const allowShort = from === ROAD_FORECAST;
    const hit = await cachedBlock(
      cache,
      key,
      start,
      end,
      allowShort,
      now().getTime(),
    );
    if (hit) return hit;
    if (terminal || deadline.aborted) return;
    signature ??= signAppleWeather(credentials, now());
    const token = await signature;
    if (!(await reserve(db, now().getTime()))) {
      terminal = 'budget-exhausted';
      return;
    }
    if (deadline.aborted || terminal) return;
    const response = await requestAppleHours(
      cell,
      {
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
      },
      token,
      deadline,
    );
    if (!response.ok) {
      if ([401, 403, 429].includes(response.status))
        terminal =
          response.status === 429 ? 'rate-limited' : 'provider-unavailable';
      await response.body?.cancel();
      return;
    }
    const raw = await readBoundedJson(response);
    const retrievedAt = now().getTime();
    const parsed = parseAppleHours(
      raw,
      { id: cell.id, coordinate: cell },
      2000,
      new Date(retrievedAt).toISOString(),
    );
    if (parsed.status !== 'valid') return;
    // Reject malformed values locally. A later gap must not erase a
    // complete estimate for an earlier arrival in the same response.
    const hours = parsed.rows.flatMap((row) => {
      const t = Date.parse(row.forecastStart);
      if (t < start || t >= end) return [];
      const checked = hour.safeParse(row);
      return checked.success ? [checked.data] : [];
    });
    const expiresAt = Math.min(
      Date.parse(parsed.metadata.expireTime),
      retrievedAt + HOUR,
    );
    const block = { retrievedAt, expiresAt, hours };
    const ttl = Math.floor((expiresAt - now().getTime()) / 1000);
    if (contiguous(hours, start, end, allowShort) && ttl >= 60)
      await cache.put(key, JSON.stringify(block), ttl).catch(() => {});
    return block;
  };

  // Fetch the last three days and the next seven together. Earlier blocks
  // are needed only by cells with possible unsealed surfaces.
  const jobs: { cell: Cell; from: number; to: number }[] = [];
  for (const cell of cells)
    jobs.push({ cell, from: -ROAD_HISTORY, to: ROAD_FORECAST });
  if (latestArrival > at + ROAD_FORECAST * HOUR)
    for (const cell of cells) jobs.push({ cell, from: ROAD_FORECAST, to: 240 });
  for (let to = -ROAD_HISTORY; to > -TRACK_HISTORY; to -= 240)
    for (const cell of cells)
      if (cell.longHistory)
        jobs.push({ cell, from: Math.max(-TRACK_HISTORY, to - 240), to });
  const run = async () => {
    while (!deadline.aborted) {
      const job = jobs.shift();
      if (!job) break;
      const block = await load(job.cell, job.from, job.to).catch(
        () => undefined,
      );
      let result = results.get(job.cell.id);
      if (!result) {
        result = {
          hours: new Map(),
          retrievedAt: Infinity,
          expiresAt: Infinity,
        };
        results.set(job.cell.id, result);
      }
      if (!block) {
        result.failure = terminal ?? 'provider-unavailable';
        continue;
      }
      result.retrievedAt = Math.min(result.retrievedAt, block.retrievedAt);
      result.expiresAt = Math.min(result.expiresAt, block.expiresAt);
      for (const row of block.hours)
        result.hours.set(Date.parse(row.forecastStart), row);
    }
  };
  await Promise.all(Array.from({ length: 4 }, run));
  return results;
};
