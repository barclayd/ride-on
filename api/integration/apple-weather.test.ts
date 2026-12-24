import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportPKCS8, generateKeyPair, jwtVerify } from 'jose';
import { HttpResponse, http } from 'msw/http';
import { z } from 'zod';
import profile from '../../evaluation/sunshine-profile-v4.json' with {
  type: 'json',
};
import { userSchema } from '../src/users/model.ts';
import {
  APPLE_NOW,
  appleWeatherFixture,
} from '../test/fixtures/apple-weather.ts';
import { groundRoute } from '../test/fixtures/ground.ts';
import {
  first,
  recommend,
  temperatureAlongRideSchema,
  upload,
} from './client.ts';
import { blendedForecast, hourlyForecast, metOffice } from './fixtures.ts';
import {
  BOB_TOKEN,
  createHarness,
  FIXED_NOW,
  type Harness,
} from './harness.ts';

const keys = await generateKeyPair('ES256', { extractable: true });
const privateKey = await exportPKCS8(keys.privateKey);
const config = JSON.stringify({
  teamId: 'TESTTEAM01',
  keyId: 'TESTKEY001',
  serviceId: 'cc.ride-on.synthetic-weather',
  privateKey,
});
type Fixture = ReturnType<typeof appleWeatherFixture>;
const apple = (change?: (data: Fixture) => void, now = APPLE_NOW) =>
  http.get(
    'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
    async ({ request, params }) => {
      assert.equal(
        new URL(request.url).searchParams.get('dataSets'),
        'forecastHourly',
      );
      const token = request.headers.get('Authorization')?.slice(7);
      assert.ok(token);
      const verified = await jwtVerify(token, keys.publicKey, {
        issuer: 'TESTTEAM01',
        subject: 'cc.ride-on.synthetic-weather',
        currentDate: new Date(now),
        algorithms: ['ES256'],
      });
      assert.equal(
        verified.protectedHeader.id,
        'TESTTEAM01.cc.ride-on.synthetic-weather',
      );
      assert.equal(verified.protectedHeader.kid, 'TESTKEY001');
      const data = appleWeatherFixture({
        latitude: Number(params.latitude),
        longitude: Number(params.longitude),
        now,
      });
      change?.(data);
      return HttpResponse.json(data);
    },
  );
const integration = (name: string, run: (h: Harness) => Promise<void>) =>
  test(name, { timeout: 20000 }, async () => {
    const h = await createHarness();
    try {
      await h.restart({ APPLE_WEATHER_CONFIG_JSON: config });
      await run(h);
    } finally {
      await h.dispose();
      assert.deepEqual(h.unexpected, []);
      assert.deepEqual(h.handlerErrors, []);
    }
  });
const readUser = async (r: { json: () => Promise<unknown> }) =>
  z.object({ user: userSchema.strip() }).parse(await r.json()).user;
const createUser = async (
  h: Harness,
  settings: Record<string, unknown> = {},
  token?: string,
) => {
  const r = await h.send('/users', {
    token,
    body: JSON.stringify({ displayName: 'Rider', settings }),
  });
  assert.equal(r.status, 201);
  return readUser(r);
};

for (const [code, expected] of [
  ['SunShowers', 'showers'],
  ['Snow', 'snow'],
  ['Breezy', 'dry'],
] as const)
  integration(
    `Apple condition chips use ${code} with sunshine disabled and reuse the cached forecast`,
    async (h) => {
      h.use(
        apple((data) => {
          for (const row of data.forecastHourly.hours) row.conditionCode = code;
        }),
      );
      const route = await upload(h);
      const initial = await recommend(h, [route.id]);
      const best = first(initial.rankings).best;
      assert.equal(best.conditions.precipitationSummary, expected);
      assert.equal(
        best.conditions.precipitationAmountBasis,
        'hourly-accumulation',
      );
      assert.equal(best.temperatureAlongRide.feelsLikeBasis, 'provider');
      assert.ok(best.temperatureAlongRide.points.every((p) => p[2] === 17));
      assert.equal(best.conditions.skyConditionDistanceFractions, null);
      assert.ok(
        best.rideHours.every(
          (hour) => hour.conditions?.precipitationSummary === expected,
        ),
      );
      const calls = h.requests.length;
      assert.equal(calls, initial.weather.locations.length);
      await h.restart();
      const cached = await recommend(h, [route.id]);
      assert.equal(h.requests.length, calls);
      assert.deepEqual(cached.rankings, initial.rankings);
    },
  );

integration(
  'Automatic selects Apple outside Taiwan before profile creation and for new users; GPX recommendations and branding survive cache restart',
  async (h) => {
    h.use(apple());
    const uploaded = await h.send('/routes', {
      contentType: 'application/gpx+xml',
      body: `<gpx version="1.1"><trk><trkseg>${Array.from({ length: 13 }, (_, i) => `<trkpt lat="${51.2 + i * 0.03}" lon="-1"><ele>50</ele></trkpt>`).join('')}</trkseg></trk></gpx>`,
    });
    assert.equal(uploaded.status, 201);
    const { route } = z
      .object({ route: z.object({ id: z.string() }) })
      .parse(await uploaded.json());
    const initial = await recommend(h, [route.id]);
    assert.equal(initial.savedUser, null);
    assert.equal(initial.weather.selectedSource?.providerId, 'apple-weather');
    assert.equal(first(initial.rankings).departuresUnknown, 0);
    assert.equal(
      first(initial.rankings).best.conditions.averageWindSpeedKph,
      7.2,
    );
    assert.equal(first(initial.rankings).best.conditions.maximumGustKph, 14.4);
    assert.equal(
      first(initial.rankings).best.conditions.maximumPrecipitationProbability,
      0.08,
    );
    const user = await createUser(h, {
      preferences: {
        distance: { minKm: 30, maxKm: 60 },
        climbing: { preference: 'flatter' },
      },
    });
    assert.deepEqual(user.settings.weather, {
      mode: 'strict',
      providerId: 'automatic',
    });
    assert.deepEqual(user.settings.forecast, {
      representation: 'deterministic',
      freshnessBasis: 'retrieval-time',
    });
    const calls = h.requests.length;
    assert.ok(calls > 0);
    await h.restart();
    const saved = await recommend(h, [route.id]);
    assert.equal(saved.weather.cache.misses, 0);
    assert.equal(h.requests.length, calls);
    const attribution = first(
      first(saved.weather.locations).provenance?.attribution ?? [],
    );
    assert.equal(attribution.text, 'Apple Weather');
    assert.match(
      attribution.logo?.lightUrl ?? '',
      /^https:\/\/weatherkit\.apple\.com\//,
    );
    assert.ok(attribution.notice?.includes('derived'));
    assert.equal(first(saved.rankings).best.factors.distance, 100);
    assert.equal(first(saved.rankings).best.factors.climbing !== null, true);
  },
);

integration(
  'the existing Met Office profile stays intact while another new user defaults to Automatic; overrides do not save',
  async (h) => {
    h.use(apple());
    const saved = await createUser(h, {
      preferences: profile.request.preferences,
      weather: profile.request.weather,
      forecast: profile.request.forecast,
    });
    assert.equal(saved.settings.weather.mode, 'strict');
    assert.deepEqual(saved.settings.weather, {
      mode: 'strict',
      providerId: 'met-office-bpf',
    });
    const other = await createUser(h, {}, BOB_TOKEN);
    assert.deepEqual(other.settings.weather, {
      mode: 'strict',
      providerId: 'automatic',
    });
    await h.restart();
    const rename = await h.send('/users/me', {
      method: 'PATCH',
      body: JSON.stringify({ expectedVersion: 1, displayName: 'Renamed' }),
    });
    const renamed = await readUser(rename);
    assert.deepEqual(renamed.settings, saved.settings);
    const route = await upload(h);
    const result = await recommend(h, [route.id], {
      weather: { mode: 'strict', providerId: 'apple-weather' },
      forecast: {
        representation: 'deterministic',
        freshnessBasis: 'retrieval-time',
      },
    });
    assert.equal(result.weather.selectedSource?.providerId, 'apple-weather');
    assert.equal(result.recommendedRouteId, route.id);
    assert.deepEqual(result.resolvedPreferences, saved.settings.preferences);
    assert.deepEqual(await readUser(await h.send('/users/me')), renamed);
  },
);

integration(
  'provider discovery offers compatible presets and selecting one swaps the real weather adapter',
  async (h) => {
    h.use(apple(), blendedForecast());
    assert.equal(
      (await h.send('/weather-providers', { token: null })).status,
      401,
    );
    const r = await h.send('/weather-providers');
    assert.equal(r.status, 200);
    const body = await r.text();
    assert.ok(!body.includes('PRIVATE KEY') && !body.includes('TESTKEY001'));
    const catalogue = z
      .object({
        defaultPolicy: z.object({ providerId: z.string() }),
        providers: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            configured: z.boolean(),
            recommendedSettings: z.object({
              weather: z.object({
                mode: z.literal('strict'),
                providerId: z.string(),
              }),
              forecast: z.object({
                representation: z.string(),
                freshnessBasis: z.string(),
              }),
            }),
          }),
        ),
      })
      .parse(JSON.parse(body));
    assert.equal(catalogue.defaultPolicy.providerId, 'automatic');
    assert.deepEqual(
      catalogue.providers.map((p) => p.id),
      ['automatic', 'taiwan-weather', 'apple-weather', 'met-office'],
    );
    assert.ok(
      catalogue.providers.every(
        (p) => p.configured === (p.id !== 'taiwan-weather'),
      ),
    );
    await createUser(h);
    const route = await upload(h);
    await recommend(h, [route.id]);
    const chosen = first(
      catalogue.providers.filter((p) => p.id === 'met-office'),
    );
    const patch = await h.send('/users/me', {
      method: 'PATCH',
      body: JSON.stringify({
        expectedVersion: 1,
        settings: chosen.recommendedSettings,
      }),
    });
    assert.equal(patch.status, 200);
    await h.restart();
    const result = await recommend(h, [route.id]);
    assert.equal(result.weather.selectedSource?.providerId, 'met-office-bpf');
    assert.equal(result.recommendedRouteId, route.id);
    assert.ok(
      h.requests.some(
        (r) => new URL(r.url).hostname === 'weatherkit.apple.com',
      ),
    );
    assert.ok(
      h.requests.some(
        (r) => new URL(r.url).hostname === 'data.hub.api.metoffice.gov.uk',
      ),
    );
  },
);

integration(
  'strict Apple quota failure stays unknown; only an explicit fallback can use Met Office, and failure is not cached',
  async (h) => {
    const rejected = http.get(
      'https://weatherkit.apple.com/api/v1/weather/*',
      () =>
        new HttpResponse('private-upstream-error', {
          status: 429,
          headers: { 'Retry-After': '60' },
        }),
    );
    h.use(rejected, metOffice());
    const route = await upload(h);
    const preferences = { minimumStandards: { maximumGustKph: 40 } };
    const strict = await recommend(h, [route.id], { preferences });
    assert.equal(strict.recommendedRouteId, null);
    assert.equal(strict.minimumStandardsStatus, 'unknown');
    assert.equal(
      first(first(strict.weather.locations).issues).retryAfterSeconds,
      60,
    );
    assert.ok(
      h.requests.every(
        (r) => new URL(r.url).hostname === 'weatherkit.apple.com',
      ),
    );
    assert.ok(!JSON.stringify(strict).includes('private-upstream-error'));
    const fallback = await recommend(h, [route.id], {
      preferences,
      weather: {
        mode: 'ordered-fallback',
        providerIds: ['apple-weather', 'met-office'],
      },
    });
    assert.equal(fallback.weather.selectedSource?.providerId, 'met-office');
    assert.equal(fallback.weather.attempts.length, 2);
    h.use(apple(), metOffice());
    const recovered = await recommend(h, [route.id]);
    assert.equal(recovered.weather.selectedSource?.providerId, 'apple-weather');
    assert.equal(recovered.recommendedRouteId, route.id);
  },
);

integration(
  'missing Apple gusts or precipitation cannot produce calm or dry recommendations',
  async (h) => {
    h.use(
      apple((data) => {
        for (const row of data.forecastHourly.hours) {
          const missing: Record<string, unknown> = row;
          delete missing.windGust;
          delete missing.precipitationAmount;
        }
      }),
    );
    const route = await upload(h);
    const result = await recommend(h, [route.id], {
      preferences: { minimumStandards: { maximumGustKph: 40 } },
    });
    assert.equal(result.recommendedRouteId, null);
    assert.equal(result.minimumStandardsStatus, 'unknown');
    assert.equal(first(result.unranked).status, 'unassessable');
    assert.ok(
      result.weather.locations.every((l) =>
        l.issues.some((i) => i.code === 'missing-data'),
      ),
    );
  },
);

integration(
  'provider expiry refreshes cached forecasts after a Worker restart before the usual cache TTL',
  async (h) => {
    h.use(
      apple((data) => {
        data.forecastHourly.metadata.expireTime = '2026-10-09T12:10:00Z';
      }),
    );
    const route = await upload(h);
    await recommend(h, [route.id]);
    const calls = h.requests.length;
    await h.restart();
    await recommend(h, [route.id]);
    assert.equal(h.requests.length, calls);
    const later = '2026-10-09T12:11:00.000Z';
    await h.restart({ TEST_NOW: later });
    h.use(apple(undefined, later));
    const refreshed = await recommend(h, [route.id]);
    assert.equal(h.requests.length, calls * 2);
    assert.equal(refreshed.weather.cache.hits, 0);
    assert.equal(
      first(refreshed.weather.locations).provenance?.retrievedAt,
      later,
    );
  },
);

integration(
  'Apple forward-hour rain periods select a dry departure, while from-wind direction favours the tailwind route',
  async (h) => {
    h.use(
      apple((data) => {
        for (const row of data.forecastHourly.hours) {
          const wet =
            Date.parse(row.forecastStart) < Date.parse('2026-10-10T10:00:00Z');
          row.precipitationChance = wet ? 0.9 : 0;
          row.precipitationAmount = wet ? 2 : 0;
          row.windSpeed = 25;
        }
      }),
    );
    const north = await upload(h, 'Tailwind', -1);
    const south = await upload(h, 'Headwind', -1, true);
    const result = await recommend(h, [south.id, north.id], {
      riding: { window: { start: '09:00', end: '14:00' } },
    });
    assert.equal(result.recommendedRouteId, north.id);
    assert.equal(
      first(result.rankings).best.departureAt,
      '2026-10-10T10:00:00.000Z',
    );
    assert.equal(
      first(result.rankings).best.conditions.maximumPrecipitationProbability,
      0,
    );
    assert.equal(
      first(result.rankings).best.conditions.assistedDistanceFraction,
      1,
    );
    assert.equal(
      result.rankings[1]?.best.conditions.assistedDistanceFraction,
      0,
    );
  },
);

integration(
  'incompatible model-run or percentile requirements and unconfigured signing fail without upstream calls',
  async (h) => {
    const route = await upload(h);
    for (const forecast of [
      { freshnessBasis: 'model-run' },
      { representation: 'ensemble-summary' },
    ]) {
      const r = await recommend(h, [route.id], { forecast });
      assert.equal(r.recommendedRouteId, null);
    }
    await h.restart({ APPLE_WEATHER_CONFIG_JSON: '' });
    const missing = await recommend(h, [route.id]);
    assert.equal(
      first(first(missing.weather.locations).issues).code,
      'not-configured',
    );
    assert.equal(h.requests.length, 0);
  },
);

integration(
  'Apple redirects are not followed with the signing token',
  async (h) => {
    h.use(
      http.get(
        'https://weatherkit.apple.com/api/v1/weather/*',
        () =>
          new HttpResponse(null, {
            status: 302,
            headers: { Location: 'https://example.invalid/collect-token' },
          }),
      ),
    );
    const route = await upload(h);
    const result = await recommend(h, [route.id]);
    assert.equal(result.recommendedRouteId, null);
    assert.ok(
      h.requests.every(
        (r) => new URL(r.url).hostname === 'weatherkit.apple.com',
      ),
    );
    assert.equal(
      first(first(result.weather.locations).issues).code,
      'upstream-unavailable',
    );
  },
);

const roadWeather = (change?: (data: Fixture) => void) =>
  http.get(
    'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
    ({ request, params }) => {
      const query = new URL(request.url).searchParams;
      const start = query.get('hourlyStart');
      const end = query.get('hourlyEnd');
      assert.ok(start && end);
      const hours = (Date.parse(end) - Date.parse(start)) / 3600000;
      assert.ok(hours > 0 && hours <= 240);
      const data = appleWeatherFixture({
        latitude: Number(params.latitude),
        longitude: Number(params.longitude),
        start,
        hours,
      });
      for (const hour of data.forecastHourly.hours) {
        const rain = hour.forecastStart === '2026-10-10T08:00:00.000Z';
        Object.assign(hour, {
          temperature: 25,
          temperatureDewPoint: 9,
          humidity: 0.35,
          windSpeed: 24,
          precipitationAmount: rain ? 0.35 : 0,
          precipitationType: rain ? 'rain' : 'clear',
          conditionCode: rain ? 'Rain' : 'Clear',
        });
      }
      change?.(data);
      return HttpResponse.json(data);
    },
  );

const roadSummary = z.object({
  modelVersion: z.literal('road-spray-experimental-v1'),
  status: z.string(),
  condition: z.string(),
  reasons: z.array(z.string()),
  source: z.object({
    providerId: z.literal('apple-weather'),
    refreshAt: z.string().nullable(),
    attribution: z.object({ notice: z.string() }),
  }),
  distanceM: z.object({
    wet: z.number(),
    damp: z.number(),
    dry: z.number(),
    unknown: z.number(),
  }),
  proposedPenaltyPoints: z.number().nullable(),
  proposedScore: z.number().nullable(),
  nextDrierDeparture: z
    .object({ departureAt: z.string(), wetM: z.number() })
    .nullable(),
  scoringApplied: z.boolean(),
  appliedPenaltyPoints: z.number(),
  unadjustedScore: z.number().nullable(),
  stretches: z.array(
    z.object({ fromM: z.number(), toM: z.number(), condition: z.string() }),
  ),
  stretchesTruncated: z.boolean(),
  lastRainEndedAt: z.iso.datetime().nullable(),
  lastRainEventMm: z.number().nullable(),
});
const rideWithRoads = z.object({
  score: z.number(),
  departureAt: z.string(),
  roadConditions: roadSummary.optional(),
});
const compareRoads = async (
  h: Harness,
  id: string,
  preferDryRoads?: boolean,
) => {
  const response = await h.send('/recommendations', {
    body: JSON.stringify({
      routeIds: [id],
      date: '2026-10-10',
      riding: { window: { start: '10:00', end: '13:10' } },
      preferences: { preferDryRoads },
    }),
  });
  assert.equal(response.status, 200);
  return first(
    z
      .object({
        rankings: z.array(
          z.object({
            best: rideWithRoads,
            alternatives: z.array(rideWithRoads),
          }),
        ),
      })
      .parse(await response.json()).rankings,
  );
};

integration(
  'dry roads move the best start and share one WeatherKit history across departures, details and restarts',
  async (h) => {
    const route = await upload(h);
    await createUser(h, { preferences: { preferDryRoads: true } });
    assert.equal(h.requests.length, 0);
    h.use(roadWeather());
    const original = await compareRoads(h, route.id, false);
    assert.equal(original.best.roadConditions, undefined);
    assert.ok(
      h.requests.every(
        (r) =>
          Date.parse(new URL(r.url).searchParams.get('hourlyStart') ?? '') >=
          Date.parse(APPLE_NOW) - 3600000,
      ),
    );
    const initialCalls = h.requests.length;
    const result = await compareRoads(h, route.id);
    const earlier = result.alternatives.find(
      (ride) => ride.departureAt === original.best.departureAt,
    );
    const roads = earlier?.roadConditions;
    assert.ok(earlier && roads);
    assert.equal(result.best.score, original.best.score);
    assert.equal(original.best.departureAt, '2026-10-10T09:00:00.000Z');
    assert.equal(result.best.departureAt, '2026-10-10T10:00:00.000Z');
    assert.equal(result.best.roadConditions?.condition, 'dry');
    assert.equal(result.best.roadConditions?.scoringApplied, true);
    assert.equal(result.best.roadConditions?.appliedPenaltyPoints, 0);
    assert.equal(roads.unadjustedScore, original.best.score);
    assert.equal(roads.scoringApplied, true);
    assert.equal(roads.appliedPenaltyPoints, roads.proposedPenaltyPoints);
    assert.equal(earlier.score, roads.proposedScore);
    assert.ok(earlier.score < result.best.score);
    assert.equal(roads.lastRainEndedAt, original.best.departureAt);
    assert.equal(roads.lastRainEventMm, 0.35);
    assert.equal(roads.stretchesTruncated, false);
    assert.deepEqual(
      roads.stretches.map((s) => s.condition),
      ['wet', 'dry'],
    );
    assert.equal(roads.status, 'estimated');
    assert.equal(roads.condition, 'wet');
    assert.ok(roads.distanceM.wet > 19000);
    assert.ok(roads.distanceM.dry > 19000);
    assert.equal(roads.distanceM.unknown, 0);
    assert.ok(roads.proposedPenaltyPoints && roads.proposedScore);
    assert.ok(
      Math.abs(
        roads.proposedScore + roads.proposedPenaltyPoints - result.best.score,
      ) < 0.001,
    );
    assert.ok(roads.nextDrierDeparture);
    assert.equal(
      roads.nextDrierDeparture.departureAt,
      '2026-10-10T09:30:00.000Z',
    );
    assert.ok(roads.nextDrierDeparture.wetM < roads.distanceM.wet);
    assert.equal(roads.source.refreshAt, '2026-10-09T13:00:00.000Z');
    assert.match(roads.source.attribution.notice, /modify Apple Weather/);
    const extra = h.requests.slice(initialCalls);
    assert.ok(extra.length > 0);
    assert.equal(
      extra.length,
      new Set(extra.map((r) => new URL(r.url).pathname)).size * 4,
    );
    assert.equal(extra.length, new Set(extra.map((r) => r.url)).size);
    assert.ok(
      extra.every((r) => new URL(r.url).hostname === 'weatherkit.apple.com'),
    );
    await h.restart();
    const cached = await compareRoads(h, route.id);
    assert.deepEqual(cached, result);
    const details = await h.send('/recommendations/road-conditions', {
      body: JSON.stringify({
        routeIds: [route.id],
        departureAt: earlier.departureAt,
      }),
    });
    assert.equal(details.status, 200);
    const detail = first(
      z
        .object({
          routes: z.array(
            z.object({
              routeId: z.string(),
              sourceHash: z.string(),
              summary: z.object({ distanceM: roadSummary.shape.distanceM }),
              sections: z.array(
                z.object({
                  condition: z.string(),
                  surface: z.string(),
                  arrivalAt: z.string(),
                  evidenceThrough: z.string(),
                }),
              ),
            }),
          ),
        })
        .parse(await details.json()).routes,
    );
    assert.equal(detail.routeId, route.id);
    assert.deepEqual(detail.summary.distanceM, roads.distanceM);
    assert.ok(detail.sections.length > 1);
    assert.ok(
      detail.sections.every(
        (s) => s.surface === 'unknown' && s.arrivalAt >= s.evidenceThrough,
      ),
    );
    assert.equal(h.requests.length, initialCalls + extra.length);
  },
);

integration(
  'dry roads details validate ownership, departure, speed and horizon before spending Apple quota',
  async (h) => {
    const route = await upload(h);
    const send = (departureAt: string, token?: string, averageSpeedKph = 20) =>
      h.send('/recommendations/road-conditions', {
        token,
        body: JSON.stringify({
          routeIds: [route.id],
          departureAt,
          averageSpeedKph,
        }),
      });
    assert.equal((await send(APPLE_NOW, BOB_TOKEN)).status, 404);
    assert.equal((await send('2026-10-09T11:59:59Z')).status, 400);
    assert.equal((await send('2026-10-19T11:00:00Z')).status, 400);
    assert.equal((await send(APPLE_NOW, undefined, 0)).status, 400);
    assert.equal(h.requests.length, 0);
  },
);

integration(
  'dry roads failures never remove a recommendation or imply a zero deduction',
  async (h) => {
    const route = await upload(h);
    h.use(apple());
    const off = await compareRoads(h, route.id);
    h.use(
      http.get(
        'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
        () => new HttpResponse(null, { status: 429 }),
      ),
    );
    const count = h.requests.length;
    const on = await compareRoads(h, route.id, true);
    const roads = on.best.roadConditions;
    assert.ok(roads);
    assert.equal(on.best.score, off.best.score);
    assert.equal(roads.unadjustedScore, off.best.score);
    assert.equal(roads.scoringApplied, false);
    assert.equal(roads.appliedPenaltyPoints, 0);
    assert.equal(roads.status, 'unknown');
    assert.equal(roads.distanceM.dry, 0);
    assert.equal(roads.proposedPenaltyPoints, null);
    assert.equal(roads.proposedScore, null);
    assert.equal(roads.nextDrierDeparture, null);
    assert.ok(roads.reasons.includes('rate-limited'));
    assert.ok(h.requests.length - count <= 4);
  },
);

integration(
  'dry roads honour the daily budget, including explicit detail requests',
  async (h) => {
    const route = await upload(h);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    await db
      .prepare(
        'INSERT INTO road_weather_usage (date, attempts) VALUES (?, 4000)',
      )
      .bind(APPLE_NOW.slice(0, 10))
      .run();
    const response = await h.send('/recommendations/road-conditions', {
      body: JSON.stringify({
        routeIds: [route.id],
        departureAt: APPLE_NOW,
      }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /budget-exhausted/);
    assert.equal(h.requests.length, 0);
  },
);

integration(
  'dry roads use one paved sample through day seven and respect a short final forecast block',
  async (h) => {
    const route = groundRoute('paved');
    const db = await h.runtime.getD1Database('ROUTES_DB');
    await db
      .prepare(
        'INSERT INTO routes (owner_id, id, name, created_at, route_json) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(
        'alice',
        route.id,
        route.name,
        route.createdAt,
        JSON.stringify(route),
      )
      .run();
    const end = Date.parse(APPLE_NOW) + 227 * 3600000;
    h.use(
      roadWeather((data) => {
        data.forecastHourly.hours = data.forecastHourly.hours.filter(
          (hour) => Date.parse(hour.forecastStart) < end,
        );
      }),
    );
    const details = async (hour: number) => {
      const response = await h.send('/recommendations/road-conditions', {
        body: JSON.stringify({
          routeIds: [route.id],
          departureAt: new Date(
            Date.parse(APPLE_NOW) + hour * 3600000,
          ).toISOString(),
        }),
      });
      assert.equal(response.status, 200);
      return first(
        z
          .object({
            routes: z.array(
              z.object({
                summary: z.object({
                  status: z.string(),
                  condition: z.string(),
                  proposedPenaltyPoints: z.number().nullable(),
                }),
              }),
            ),
          })
          .parse(await response.json()).routes,
      ).summary;
    };
    assert.equal((await details(164)).condition, 'dry');
    assert.equal(h.requests.length, 1);
    assert.equal((await details(226)).condition, 'dry');
    assert.equal(h.requests.length, 2);
    assert.deepEqual(await details(227), {
      status: 'unknown',
      condition: 'unknown',
      proposedPenaltyPoints: null,
    });
    assert.equal(h.requests.length, 2);
  },
);

integration(
  'dry roads keep the chosen ride forecast when Apple history is missing required fields',
  async (h) => {
    await createUser(h, { weatherProviderId: 'met-office' });
    h.use(
      blendedForecast(),
      metOffice(),
      roadWeather((data) => {
        for (const hour of data.forecastHourly.hours)
          if (hour.forecastStart === APPLE_NOW)
            Object.assign(hour, { humidity: null });
      }),
    );
    const route = await upload(h);
    const original = await compareRoads(h, route.id, false);
    assert.ok(
      h.requests.every(
        (r) => new URL(r.url).hostname !== 'weatherkit.apple.com',
      ),
    );
    const result = await compareRoads(h, route.id, true);
    assert.equal(result.best.score, original.best.score);
    assert.equal(result.best.roadConditions?.status, 'unknown');
    assert.ok(
      result.best.roadConditions?.reasons.includes('incomplete-weather'),
    );
    assert.equal(result.best.roadConditions?.proposedPenaltyPoints, null);
  },
);

integration(
  'dry roads override changes Best pick in both endpoints, preserves the original snapshot score and quietly resets comparison history',
  async (h) => {
    await createUser(h);
    const left = await upload(h, 'West', -2);
    const right = await upload(h, 'East', -1);
    const routeIds = [left.id, right.id];
    const window = { start: '10:00', end: '12:10' };
    assert.equal(
      (
        await h.send('/route-selection', {
          method: 'PUT',
          body: JSON.stringify({ expectedVersion: 0, routeIds }),
        })
      ).status,
      200,
    );
    const compare = async (preferDryRoads?: boolean) => {
      const res = await h.send('/recommendations', {
        body: JSON.stringify({
          routeIds,
          date: '2026-10-10',
          riding: { window },
          preferences: { preferDryRoads },
        }),
      });
      assert.equal(res.status, 200);
      return z
        .object({
          recommendationId: z.string(),
          recommendation: z.object({
            kind: z.literal('best_pick'),
            routeId: z.string(),
          }),
          rankings: z.array(
            z.object({
              routeId: z.string(),
              best: rideWithRoads.extend({
                scoreChange: z.unknown(),
                previous: z.unknown(),
              }),
            }),
          ),
        })
        .parse(await res.json());
    };
    h.use(roadWeather());
    const off = await compare();
    const winner = first(off.rankings);
    const other = first(off.rankings.slice(1));
    assert.equal(winner.best.score, other.best.score);
    const calls = h.requests.length;
    const explicitOff = await compare(false);
    assert.deepEqual(explicitOff.rankings, off.rankings);
    assert.equal(h.requests.length, calls);
    const wetLongitude = winner.routeId === left.id ? -2 : -1;
    h.use(
      roadWeather((data) => {
        if (
          Math.abs(data.forecastHourly.metadata.longitude - wetLongitude) < 0.2
        )
          return;
        for (const row of data.forecastHourly.hours)
          Object.assign(row, {
            precipitationAmount: 0,
            precipitationType: 'clear',
            conditionCode: 'Clear',
          });
      }),
    );
    await h.restart({ TEST_NOW: '2026-10-09T12:01:00.000Z' });
    const on = await compare(true);
    assert.equal(on.recommendation.routeId, other.routeId);
    assert.equal(first(on.rankings).routeId, other.routeId);
    const loser = first(on.rankings.slice(1)).best;
    assert.ok(loser.score < winner.best.score);
    assert.equal(loser.roadConditions?.unadjustedScore, winner.best.score);
    assert.equal(loser.scoreChange, null);
    assert.equal(loser.previous, null);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    const snapshot = await db
      .prepare('SELECT snapshot_json FROM recommendation_snapshots WHERE id=?')
      .bind(on.recommendationId)
      .first<{ snapshot_json: string }>();
    assert.ok(snapshot);
    const saved = z
      .object({ rankings: z.array(z.object({ best: rideWithRoads })) })
      .parse(JSON.parse(snapshot.snapshot_json));
    assert.equal(saved.rankings[1]?.best.score, loser.score);
    assert.equal(
      saved.rankings[1]?.best.roadConditions?.unadjustedScore,
      winner.best.score,
    );
    const next = await h.send('/recommendations/next-windows', {
      body: JSON.stringify({
        routeIds,
        after: { date: '2026-10-09', window },
        preferences: { preferDryRoads: true },
      }),
    });
    assert.equal(next.status, 200);
    const tomorrow = first(
      z
        .object({
          windows: z.array(
            z.object({
              recommendationKind: z.string(),
              best: rideWithRoads.extend({ routeId: z.string() }),
            }),
          ),
        })
        .parse(await next.json()).windows,
    );
    assert.equal(tomorrow.recommendationKind, 'best_pick');
    assert.equal(tomorrow.best.routeId, other.routeId);
    assert.equal(tomorrow.best.roadConditions?.scoringApplied, true);
    await h.restart({ TEST_NOW: '2026-10-09T12:02:00.000Z' });
    const restored = first((await compare()).rankings);
    assert.equal(restored.routeId, winner.routeId);
    assert.equal(restored.best.scoreChange, null);
    assert.equal(restored.best.roadConditions, undefined);
    assert.deepEqual(restored.best.previous, {
      score: winner.best.score,
      generatedAt: APPLE_NOW,
    });
  },
);

integration(
  'dry roads leave partial coverage unchanged and never supply a climbing score without elevation',
  async (h) => {
    const route = await upload(h);
    h.use(
      roadWeather((data) => {
        for (const row of data.forecastHourly.hours)
          if (row.forecastStart === '2026-10-10T10:00:00.000Z')
            Object.assign(row, {
              precipitationAmount: 2,
              precipitationType: 'rain',
            });
      }),
    );
    const run = async (
      preferDryRoads: boolean,
      preference: 'neutral' | 'flatter' = 'neutral',
    ) => {
      const res = await h.send('/recommendations', {
        body: JSON.stringify({
          routeIds: [route.id],
          date: '2026-10-10',
          riding: { window: { start: '10:00', end: '12:10' } },
          preferences: { preferDryRoads, climbing: { preference } },
        }),
      });
      assert.equal(res.status, 200);
      return z
        .object({
          rankings: z.array(z.object({ best: rideWithRoads })),
          unranked: z.array(
            z.object({
              partialAssessment: z.object({
                score: z.null(),
                reasonCode: z.literal('missing-elevation'),
                roadConditions: roadSummary,
              }),
            }),
          ),
        })
        .parse(await res.json());
    };
    const off = first((await run(false)).rankings).best;
    const best = first((await run(true)).rankings).best;
    const roads = best.roadConditions;
    assert.ok(roads && roads.distanceM.unknown > 0 && roads.distanceM.wet > 0);
    assert.equal(roads.status, 'partial');
    assert.equal(roads.scoringApplied, false);
    assert.equal(roads.appliedPenaltyPoints, 0);
    assert.equal(roads.proposedScore, null);
    assert.equal(best.score, off.score);
    const missing = await run(true, 'flatter');
    assert.equal(missing.rankings.length, 0);
    const partial = first(missing.unranked).partialAssessment;
    assert.equal(partial.roadConditions.scoringApplied, false);
    assert.equal(partial.roadConditions.unadjustedScore, null);
  },
);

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
