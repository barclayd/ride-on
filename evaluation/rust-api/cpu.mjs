// Independent compute-only run. Measure main-thread execution in Node so that
// scheduler stalls and storage latency don't dominate these small differences.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { requiredWeatherFor } from '../../api/src/recommendations/engine.ts';
import {
  mergeSettings,
  settingsSchema,
} from '../../api/src/recommendations/input.ts';
import { mergeDays } from '../../api/src/recommendations/multi-day.ts';
import { createComparisonCache } from '../../api/src/recommendations/prepared-weather.ts';
import { importGpx } from '../../api/src/routes/gpx.ts';
import { normaliseAppleWeather } from '../../api/src/weather/apple-weather.ts';
import { APPLE_NOW } from '../../api/test/fixtures/apple-weather.ts';
import { gpx, modes, orders, request, weather } from './fixture.mjs';
import { engine } from './worker.mjs';

const now = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
const path = new URL(
  '../../api/src/recommendations/engine.ts',
  import.meta.url,
);
const batch = new URL('batch.mjs', import.meta.url);
globalThis.compiled = new WebAssembly.Module(
  readFileSync('target/wasm32-unknown-unknown/release/ride_batch.wasm'),
);
// Load three distinct instances of the production module with the same
// substitutions as the Worker. No file in the API tree is rewritten.
const hooks = registerHooks({
  load(url, context, next) {
    if (url === batch.href)
      return {
        format: 'module',
        shortCircuit: true,
        source: readFileSync(batch, 'utf8').replaceAll(
          'performance.now()',
          'globalThis.stats.now()',
        ),
      };
    if (!url.startsWith(`${path.href}?`)) return next(url, context);
    const mode = new URL(url).searchParams.get('mode');
    const source = engine(readFileSync(path, 'utf8'), mode)
      .replace("'bench:batch'", JSON.stringify(batch.href))
      .replace(
        "import module from './batch.wasm';",
        'const module = globalThis.compiled;',
      )
      .replaceAll('performance.now()', 'globalThis.stats.now()');
    return { format: 'module-typescript', shortCircuit: true, source };
  },
});
const scorers = {};
for (const mode of modes) {
  scorers[mode] = (await import(`${path.href}?mode=${mode}`)).recommendRides;
}
hooks.deregister();

const output = 'target/cpu.csv';
writeFileSync(
  output,
  'case,round,order,mode,engine,search,kernel,departures,legs\n',
);
const smoke = process.argv.includes('--smoke');
for (const [varied, count, dense] of [
  [false, 3],
  [false, 12],
  [true, 3],
  [true, 12],
  [true, 12, true],
]) {
  const name = `${varied ? 'varied' : 'steady'}-${dense ? 'dense' : count}`;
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
    return result;
  });
  const instant = Date.parse(APPLE_NOW);
  let expected;
  for (let n = smoke ? 0 : -6; n < (smoke ? 1 : 30); n++) {
    for (const [order, index] of orders[(n + 6) % orders.length].entries()) {
      const mode = modes[index];
      const stats = {
        now,
        search: 0,
        kernel: 0,
        bytes: 0,
        legs: 0,
        departures: 0,
      };
      globalThis.stats = stats;
      const started = now();
      const cache = createComparisonCache();
      const daily = inputs.map((input) =>
        scorers[mode](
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
          undefined,
          undefined,
          cache,
        ),
      );
      const result = mergeDays(daily, varied);
      const ms = now() - started;
      const json = JSON.stringify([daily, result]);
      expected ??= json;
      assert.ok(json === expected, `${name} ${mode} engine mismatch`);
      if (n >= 0)
        appendFileSync(
          output,
          `${[name, n + 1, order + 1, mode, ms.toFixed(3), stats.search.toFixed(3), stats.kernel.toFixed(3), stats.departures, stats.legs].join(',')}\n`,
        );
    }
  }
  console.log(name, 'matched');
}
