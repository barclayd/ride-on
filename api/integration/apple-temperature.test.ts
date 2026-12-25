import assert from 'node:assert/strict';
import { jwtVerify } from 'jose';
import { HttpResponse, http } from 'msw/http';
import { z } from 'zod';
import { integration, keys, roadWeather } from './apple-weather-helpers.ts';
import { first, temperatureAlongRideSchema, upload } from './client.ts';
import { hourlyForecast, metOffice } from './fixtures.ts';
import { FIXED_NOW, type Harness } from './harness.ts';

const adaptiveRide = z.object({
  score: z.number(),
  temperatureAlongRide: temperatureAlongRideSchema.optional(),
  temperatureAssessment: z.object({
    seasonal: z.object({
      status: z.string(),
      coveredDistanceFraction: z.number(),
      source: z
        .object({ version: z.string(), attribution: z.string() })
        .nullable(),
    }),
    effectiveMinimumC: z.object({ minimum: z.number(), maximum: z.number() }),
    adaptation: z
      .object({
        status: z.string(),
        reason: z.string(),
        explanation: z.string().min(1),
        recentC: z.number().optional(),
        appliedPenaltyPoints: z.number(),
        fromDate: z.string().optional(),
        throughDate: z.string().optional(),
        source: z
          .object({
            providerId: z.literal('apple-weather'),
            attribution: z.object({ notice: z.string() }),
          })
          .optional(),
      })
      .optional(),
  }),
});
const compareTemperature = async (
  h: Harness,
  routeIds: string[],
  seasonal = true,
  temperature = 0.3,
) => {
  const response = await h.send('/recommendations', {
    body: JSON.stringify({
      routeIds,
      date: '2026-10-10',
      weather: { mode: 'strict', providerId: 'met-office' },
      forecast: {
        representation: 'deterministic',
        freshnessBasis: 'model-run',
      },
      preferences: {
        weights: { temperature },
        temperature: {
          seasonalTolerance: seasonal ? 'cooler-winters' : 'none',
          comfortMinC: 16,
          comfortMaxC: 32,
        },
      },
    }),
  });
  assert.equal(response.status, 200);
  return z
    .object({
      rankings: z.array(
        z.object({ best: adaptiveRide, alternatives: z.array(adaptiveRide) }),
      ),
      weather: z.object({
        refreshAt: z.string(),
        attribution: z.array(z.object({ text: z.string() })),
        selectedSource: z.object({ providerId: z.literal('met-office') }),
      }),
    })
    .parse(await response.json());
};
const mildMetOffice = () =>
  metOffice(({ request }) =>
    HttpResponse.json(
      hourlyForecast(request, { values: () => ({ screenTemperature: 20 }) }),
    ),
  );
const historyCalls = (h: Harness) =>
  h.requests.filter((r) => new URL(r.url).hostname === 'weatherkit.apple.com');

integration(
  'adaptive scoring shares only two recent history calls across nearby routes and slots, independently of the Met Office forecast',
  async (h) => {
    const ids = [(await upload(h)).id, (await upload(h, 'Nearby', -0.999)).id];
    h.use(
      mildMetOffice(),
      roadWeather((data) => {
        data.forecastHourly.metadata.expireTime = '2026-10-09T12:20:00.000Z';
        for (const row of data.forecastHourly.hours) {
          const hour = new Date(row.forecastStart).getUTCHours();
          row.temperature = hour >= 8 && hour < 16 ? 28 : 4;
        }
      }),
    );
    const off = await compareTemperature(h, ids, false);
    assert.equal(
      first(off.rankings).best.temperatureAssessment.adaptation,
      undefined,
    );
    assert.equal(historyCalls(h).length, 0);
    const on = await compareTemperature(h, ids);
    assert.equal(historyCalls(h).length, 2);
    assert.equal(on.weather.refreshAt, '2026-10-09T12:20:00.000Z');
    assert.equal(on.rankings.length, 2);
    for (const route of on.rankings) {
      for (const ride of [route.best, ...route.alternatives]) {
        const adaptation = ride.temperatureAssessment.adaptation;
        assert.equal(adaptation?.status, 'complete');
        assert.equal(adaptation.recentC, 28);
        assert.equal(adaptation.fromDate, '2026-09-25');
        assert.equal(adaptation.throughDate, '2026-10-08');
        assert.equal(adaptation.appliedPenaltyPoints, 3);
        assert.equal(adaptation.reason, 'cooler');
        assert.ok(adaptation.source?.attribution.notice);
      }
    }
    assert.equal(
      first(on.rankings).best.score,
      first(off.rankings).best.score - 3,
    );
    await h.restart();
    const cached = await compareTemperature(h, ids);
    assert.deepEqual(cached.rankings, on.rankings);
    assert.equal(historyCalls(h).length, 2);
  },
);

integration(
  'incomplete or rate-limited temperature history falls back to seasonal scoring without poisoning the cache',
  async (h) => {
    const ids = [(await upload(h)).id];
    h.use(
      mildMetOffice(),
      roadWeather((data) => {
        data.forecastHourly.hours.shift();
      }),
    );
    const gap = first((await compareTemperature(h, ids)).rankings).best;
    assert.equal(
      gap.temperatureAssessment.adaptation?.reason,
      'missing-history',
    );
    assert.equal(gap.temperatureAssessment.adaptation?.appliedPenaltyPoints, 0);
    h.use(
      mildMetOffice(),
      http.get(
        'https://weatherkit.apple.com/api/v1/weather/*',
        () => new HttpResponse(null, { status: 429 }),
      ),
    );
    const limited = first((await compareTemperature(h, ids)).rankings).best;
    assert.equal(
      limited.temperatureAssessment.adaptation?.reason,
      'rate-limited',
    );
    assert.equal(limited.score, gap.score);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    await db
      .prepare('UPDATE temperature_history_usage SET attempts=2000')
      .run();
    const capped = first((await compareTemperature(h, ids)).rankings).best;
    assert.equal(
      capped.temperatureAssessment.adaptation?.reason,
      'budget-exhausted',
    );
    assert.equal(capped.score, gap.score);
    assert.equal(historyCalls(h).length, 2);
  },
);

const coolForecast = () =>
  metOffice(({ request }) =>
    HttpResponse.json(
      hourlyForecast(request, { values: () => ({ screenTemperature: 13 }) }),
    ),
  );
const statisticsPath =
  'https://weatherkit.apple.com/api/v2/statistics/monthly/:latitude/:longitude';
const monthlyWeather = (limitLatitude = 90) =>
  http.get(statisticsPath, async ({ params, request }) => {
    const query = new URL(request.url).searchParams;
    assert.equal(query.get('dataSets'), 'temperature');
    assert.equal(query.get('start'), '1');
    assert.equal(query.get('end'), '12');
    const token = request.headers.get('Authorization')?.slice(7);
    assert.ok(token);
    await jwtVerify(token, keys.publicKey, {
      issuer: 'TESTTEAM01',
      subject: 'cc.ride-on.synthetic-weather',
      currentDate: new Date(FIXED_NOW),
      algorithms: ['ES256'],
    });
    const readTime = Date.parse(FIXED_NOW) / 1000;
    const latitude = Number(params.latitude);
    if (latitude > limitLatitude) return HttpResponse.json({ months: [] });
    return HttpResponse.json({
      metadata: {
        latitude,
        longitude: Number(params.longitude),
        readTime,
        expireTime: readTime + 600,
        temporarilyUnavailable: false,
      },
      baselineStart: 0,
      months: Array.from({ length: 12 }, (_, i) => ({
        month: i + 1,
        temperature: { min: 4, max: 10 },
      })),
    });
  });
const coolHistory = () =>
  roadWeather((data) => {
    for (const hour of data.forecastHourly.hours) hour.temperature = 13;
  });
const monthlyCalls = (h: Harness) =>
  historyCalls(h).filter((r) => r.url.includes('/statistics/'));

integration(
  'outside HadUK, seasonal scoring uses local monthly temperatures and reuses nearby cells across rides, departures and restarts',
  async (h) => {
    const ids = [
      (await upload(h, 'Germany', 10.01)).id,
      (await upload(h, 'Nearby', 10.012)).id,
    ];
    h.use(coolForecast(), monthlyWeather(), coolHistory());
    const off = await compareTemperature(h, ids, false);
    await compareTemperature(h, ids, true, 0);
    assert.equal(historyCalls(h).length, 0);
    const on = await compareTemperature(h, ids);
    const urls = monthlyCalls(h).map((r) => r.url);
    assert.ok(urls.length > 1);
    assert.equal(new Set(urls).size, urls.length);
    assert.equal(historyCalls(h).length, urls.length + 2);
    assert.equal(on.weather.refreshAt, '2026-10-09T12:10:00.000Z');
    assert.equal(
      on.weather.attribution.filter((a) => a.text === 'Apple Weather').length,
      1,
    );
    assert.equal(on.rankings.length, 2);
    for (const { best } of on.rankings) {
      assert.ok(best.score > first(off.rankings).best.score);
      assert.equal(best.temperatureAssessment.seasonal.status, 'complete');
      assert.match(
        best.temperatureAssessment.seasonal.source?.attribution ?? '',
        /Apple Weather/,
      );
      assert.equal(best.temperatureAssessment.adaptation?.status, 'complete');
      assert.deepEqual(best.temperatureAssessment.effectiveMinimumC, {
        minimum: 13,
        maximum: 13,
      });
      assert.equal(best.temperatureAlongRide?.usual?.averageHighC, 10);
      assert.equal(best.temperatureAlongRide?.usual?.averageLowC, 4);
    }
    await h.restart();
    assert.deepEqual((await compareTemperature(h, ids)).rankings, on.rankings);
    assert.equal(historyCalls(h).length, urls.length + 2);
  },
);

integration(
  'missing cells, provider limits and the daily statistics cap preserve the forecast and fall back per section',
  async (h) => {
    const ids = [(await upload(h, 'Germany', 10.01)).id];
    h.use(
      coolForecast(),
      http.get(statisticsPath, () => new HttpResponse(null, { status: 429 })),
    );
    const compare = async (enabled = true) =>
      first((await compareTemperature(h, ids, enabled)).rankings).best;
    const off = await compare(false);
    const unavailable = await compare();
    assert.equal(unavailable.score, off.score);
    assert.equal(
      unavailable.temperatureAssessment.seasonal.status,
      'unavailable',
    );
    assert.equal(unavailable.temperatureAssessment.seasonal.source, null);
    assert.equal(
      unavailable.temperatureAssessment.adaptation?.reason,
      'missing-climate',
    );
    const attempts = monthlyCalls(h).length;
    assert.ok(attempts > 0 && attempts <= 4);
    assert.equal(historyCalls(h).length, attempts);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    await db
      .prepare('UPDATE temperature_statistics_usage SET attempts=1000')
      .run();
    assert.equal((await compare()).score, off.score);
    assert.equal(historyCalls(h).length, attempts);
    await db
      .prepare('UPDATE temperature_statistics_usage SET attempts=0')
      .run();
    h.use(coolForecast(), monthlyWeather(51.4), coolHistory());
    const partial = await compare();
    assert.equal(partial.temperatureAssessment.seasonal.status, 'partial');
    assert.deepEqual(partial.temperatureAssessment.effectiveMinimumC, {
      minimum: 13,
      maximum: 16,
    });
    assert.ok(partial.score > off.score);
    h.use(coolForecast(), monthlyWeather(), coolHistory());
    const full = await compare();
    assert.equal(
      full.temperatureAssessment.seasonal.coveredDistanceFraction,
      1,
    );
    assert.ok(full.score > partial.score);
  },
);
