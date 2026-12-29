// After bun run build:rust, run from api/ with Node 24.6+:
//   node --experimental-transform-types scripts/scoring-benchmark.mjs rust/target/baseline 15
// The first argument is a copy of the previous api/src (with installed dependencies
// available above it). Fixtures are synthetic. No HTTP or storage calls are made.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gpx, request, weather } from '../../evaluation/rust-api/fixture.mjs';
import {
  requiredWeatherFor,
  recommendRides as rs,
} from '../src/recommendations/engine.ts';
import { mergeSettings, settingsSchema } from '../src/recommendations/input.ts';
import { mergeDays } from '../src/recommendations/multi-day.ts';
import { createComparisonCache as rsCache } from '../src/recommendations/prepared-weather.ts';
import { importGpx } from '../src/routes/gpx.ts';
import { normaliseAppleWeather } from '../src/weather/apple-weather.ts';
import { APPLE_NOW } from '../test/fixtures/apple-weather.ts';

const baseline = process.argv[2];
assert(baseline, 'Supply the path to the baseline api/src directory.');
const reference = (file) =>
  import(pathToFileURL(resolve(baseline, 'recommendations', file)));
const { mergeDays: jsMerge } = await reference('multi-day.ts');
const { recommendRides: js } = await reference('engine.ts');
const { createComparisonCache: jsCache } = await reference(
  'prepared-weather.ts',
);
const rounds = Number(process.argv[3] ?? 15);
assert(
  Number.isInteger(rounds) && rounds > 0,
  'Rounds must be a positive integer.',
);
console.log(process.version, rounds, 'paired rounds, thread CPU milliseconds');
const now = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

const warm = rounds > 4 ? 4 : 0;
const med = (a) => {
  const sorted = a.toSorted((x, y) => x - y);
  return (
    (sorted[Math.floor((a.length - 1) / 2)] +
      sorted[Math.floor(a.length / 2)]) /
    2
  );
};
for (const [varied, count, dense, irregular] of [
  [false, 3],
  [false, 12],
  [true, 3],
  [true, 12],
  [true, 12, true],
  [true, 3, true, true],
]) {
  const name = irregular
    ? 'irregular-seasonal-3'
    : `${varied ? 'varied' : 'steady'}-${dense ? 'dense' : count}`;
  const routes = await Promise.all(
    Array.from({ length: count }, (_, i) => importGpx(gpx(i, varied))),
  );
  const ids = routes.map((r) => r.id);
  const patch = request(ids, varied, count, dense);
  const settings = settingsSchema.parse(
    mergeSettings({
      ...patch,
      weather: { mode: 'strict', providerId: 'apple-weather' },
    }),
  );
  if (irregular)
    settings.preferences.temperature.seasonalTolerance = 'cooler-winters';
  const inputs = Array.from({ length: count === 3 ? 1 : 5 }, (_, i) => ({
    ...settings,
    routeIds: ids,
    riding: { ...settings.riding, window: 'daylight' },
    date: `2026-10-${10 + i}`,
  }));
  const locations = routes.flatMap((r) => r.weatherLocations);
  const required = requiredWeatherFor(inputs[0]);
  const forecasts = locations.map((site) => {
    const result = normaliseAppleWeather(
      weather(site.coordinate, varied),
      site,
      {
        locations,
        required,
        range: { start: '2026-10-09T11:00:00Z', end: '2026-10-19T11:00:00Z' },
        maxLocationDistanceM: 10000,
        maxAgeSeconds: 7200,
        maxTimeStepSeconds: 3600,
        freshnessBasis: 'retrieval-time',
      },
      APPLE_NOW,
    );
    assert.notEqual(result.status, 'unavailable');
    // Exercise timed period events alongside subhourly temperature knots,
    // unrecognized cloud symbols, missing evidence and adaptive cold loss.
    if (irregular)
      for (const series of result.series) {
        const quantity =
          series.descriptor.measure?.quantity ?? series.descriptor.quantity;
        if (quantity === 'air-temperature') {
          const [sample] = series.samples.slice(20);
          const validAt = new Date(
            Date.parse(sample.validAt) + 1_800_000,
          ).toISOString();
          series.samples.splice(21, 0, {
            validAt,
            time: { kind: 'instant', at: validAt },
            value: 4.75,
          });
        }
        if (quantity === 'sky-condition') series.samples[22].value = null;
        if (quantity === 'wind-gust') {
          series.samples[24].value = null;
          for (const sample of series.samples) {
            sample.validAt = new Date(
              Date.parse(sample.validAt) + 1_800_000,
            ).toISOString();
          }
        }
      }
    return result;
  });
  const instant = Date.parse(APPLE_NOW);
  const history = irregular
    ? Object.fromEntries(
        ids.map((id) => [
          id,
          {
            status: 'complete',
            recentC: 21,
            memoryDays: 7,
            seasonalTrendC: 1,
            normalMaximumC: 17,
            fromDate: '2026-09-25',
            throughDate: '2026-10-08',
            retrievedAt: APPLE_NOW,
            refreshAt: '2026-10-10T12:00:00.000Z',
          },
        ]),
      )
    : undefined;
  const time = { js: [], rs: [] };
  // Alternate execution order to reduce bias from warmup and garbage collection.
  let matches = 0;
  let departures = 0;
  let expected;
  for (let i = -warm; i < rounds; i++) {
    const configs = [
      ['js', js, jsCache, jsMerge],
      ['rs', rs, rsCache, mergeDays],
    ];
    if (i % 2 === 0) configs.reverse();
    for (const [mode, score, cache, merge] of configs) {
      const start = now();
      const prepared = cache();
      const daily = inputs.map((input) =>
        score(
          routes,
          input,
          forecasts,
          instant,
          10000,
          3,
          undefined,
          undefined,
          undefined,
          undefined,
          history,
          undefined,
          prepared,
        ),
      );
      const result = merge(daily, varied);
      const ms = now() - start;
      if (i >= 0) time[mode].push(ms);
      const json = JSON.stringify([daily, result]);
      expected ??= json;
      assert.ok(expected === json, `${name} differs in ${mode} iteration ${i}`);
      matches++;
      departures = daily.reduce(
        (sum, day) =>
          sum +
          [...day.rankings, ...day.unranked].reduce(
            (n, r) => n + r.departuresTested,
            0,
          ),
        0,
      );
    }
  }
  const before = med(time.js),
    after = med(time.rs);
  console.log(
    name,
    matches,
    'matched',
    departures,
    'departures',
    'median ms (baseline, Rust)',
    before.toFixed(2),
    after.toFixed(2),
    `${(100 * (1 - after / before)).toFixed(1)}% reduction`,
  );
}
