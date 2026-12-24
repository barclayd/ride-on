/** Explicit local benchmark. Synthetic GPX, ephemeral credentials and MSW only; no live quota. */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { exportPKCS8, generateKeyPair } from 'jose';
import { HttpResponse, http } from 'msw/http';
import { z } from 'zod';
import { createHarness } from '../integration/harness.ts';
import { appleWeatherFixture } from '../test/fixtures/apple-weather.ts';

// Keep the original cold/warm run as the default. The suite adds a small
// plan, primes each workload and checks five complete warm responses.
const suite = process.argv.includes('--suite');
const varied = process.argv.includes('--varied');
const fixture = (options: {
  latitude: number;
  longitude: number;
  start: string;
  hours: number;
}) => {
  const d = appleWeatherFixture(options);
  if (varied) {
    const offset =
      Math.round(options.latitude * 1000) +
      Math.round(options.longitude * 1000);
    for (const [i, h] of d.forecastHourly.hours.entries()) {
      const n = (i + offset) % 24;
      h.temperature = 8 + n;
      h.temperatureApparent = 6 + n;
      h.windSpeed = 1 + ((n * 7) % 23);
      h.windGust = h.windSpeed + 8;
      h.windDirection = n * 15;
      h.conditionCode = n < 3 ? 'Rain' : n < 10 ? 'Cloudy' : 'Clear';
      h.precipitationAmount = n < 3 ? 1 : 0;
      h.precipitationChance = n < 3 ? 0.7 : 0.04;
      h.cloudCover = n / 24;
    }
  }
  return d;
};
const h = await createHarness();
try {
  const keys = await generateKeyPair('ES256', { extractable: true });
  await h.restart({
    APPLE_WEATHER_CONFIG_JSON: JSON.stringify({
      teamId: 'TESTTEAM01',
      keyId: 'TESTKEY001',
      serviceId: 'cc.ride-on.benchmark',
      privateKey: await exportPKCS8(keys.privateKey),
    }),
  });
  h.use(
    http.get(
      'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
      ({ params }) =>
        HttpResponse.json(
          fixture({
            latitude: Number(params.latitude),
            longitude: Number(params.longitude),
            start: '2026-10-09T11:00:00Z',
            hours: 240,
          }),
        ),
    ),
  );
  const routeIds: string[] = [];
  for (let r = 0; r < 12; r++) {
    const points = Array.from(
      { length: 201 },
      (_, p) =>
        `<trkpt lat="${51.2 + p * 0.0045}" lon="${-1 + r * 0.005 + (varied ? 0.014 * Math.sin(p / 5 + r) : 0)}"><ele>${50 + 10 * Math.sin(p / 10)}</ele></trkpt>`,
    ).join('');
    const res = await h.send('/routes', {
      contentType: 'application/gpx+xml',
      body: `<gpx version="1.1"><trk><name>Synthetic ${r}</name><trkseg>${points}</trkseg></trk></gpx>`,
    });
    if (res.status !== 201) throw new Error('Synthetic route import failed.');
    routeIds.push(
      z.object({ route: z.object({ id: z.string() }) }).parse(await res.json())
        .route.id,
    );
  }
  const measurements = [];
  const cases = suite ? [3, 12] : [12];
  const runs = suite
    ? ['cold', 'prime', ...Array<string>(5).fill('warm')]
    : ['cold', 'warm'];
  const warmMediansMs: Record<string, number | undefined> = {};
  const db = await h.runtime.getD1Database('ROUTES_DB');
  for (const routes of cases) {
    const request = JSON.stringify({
      routeIds: routeIds.slice(0, routes),
      ...(routes === 3
        ? { date: '2026-10-10' }
        : { days: { kind: 'range', start: '2026-10-10', end: '2026-10-14' } }),
      preferences: {
        climbing: { preference: 'flatter' },
        distance: { minKm: 80, maxKm: 120 },
        ...(varied
          ? {
              wind: {
                preferTailwind: true,
                prioritiseTailwindOpportunities: true,
              },
              weights: { clearSkies: 0.1, sunshine: 0.25 },
              temperature: { coldSensitivity: 'high' },
              minimumStandards: { maximumGustKph: 30 },
            }
          : {}),
      },
    });
    let reference: string | undefined;
    const warm: number[] = [];
    for (const state of runs) {
      const count = h.requests.length;
      const started = performance.now();
      const res = await h.send('/recommendations', { body: request });
      const body = await res.text();
      const durationMs = performance.now() - started;
      if (res.status !== 200)
        throw new Error(`Benchmark failed: ${res.status}`);
      const data = z
        .object({
          rankings: z.array(z.object({ departuresTested: z.number() })),
          days: z.array(z.unknown()),
        })
        .parse(JSON.parse(body));
      if (suite) {
        // Keep repeated requests below the synthetic rider's storage cap.
        // This only touches the harness's ephemeral D1, outside the timer.
        await db
          .prepare("DELETE FROM tracking_contexts WHERE owner_id = 'alice'")
          .run();
        assert.equal(data.rankings.length, routes);
        if (state !== 'cold') {
          assert.equal(
            h.requests.length,
            count,
            'Warm request fetched upstream weather',
          );
          const stable = body.replace(
            /"recommendation(Ref|Id)":"[0-9a-f-]{36}"/g,
            '"recommendation$1":"uuid"',
          );
          reference ??= stable;
          assert.ok(
            stable === reference,
            'Warm recommendation changed between rounds',
          );
          if (state === 'prime') continue;
        }
      }
      if (state === 'warm') warm.push(Math.round(durationMs));
      measurements.push({
        state,
        durationMs: Math.round(durationMs),
        upstreamCalls: h.requests.length - count,
        responseBytes: Buffer.byteLength(body),
        rankedRoutes: data.rankings.length,
        days: data.days.length,
        departureCandidates: data.rankings.reduce(
          (n, r) => n + r.departuresTested,
          0,
        ),
      });
    }
    warm.sort((a, b) => a - b);
    warmMediansMs[routes] = warm[Math.floor(warm.length / 2)];
  }
  if (h.unexpected.length || h.handlerErrors.length)
    throw new Error('Unexpected benchmark HTTP request.');
  console.log(
    JSON.stringify(
      {
        scope:
          'Local real Worker/D1/KV; mocked upstream; end-to-end wall time, not production CPU or network latency',
        routeDistanceKm: varied ? undefined : 100,
        varied,
        warmMediansMs,
        routePoints: 201,
        measurements,
      },
      null,
      2,
    ),
  );
} finally {
  await h.dispose();
}
