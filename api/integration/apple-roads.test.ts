import assert from 'node:assert/strict';
import { HttpResponse, http } from 'msw/http';
import { z } from 'zod';
import { APPLE_NOW } from '../test/fixtures/apple-weather.ts';
import { groundRoute } from '../test/fixtures/ground.ts';
import {
  apple,
  createUser,
  integration,
  roadWeather,
} from './apple-weather-helpers.ts';
import { first, upload } from './client.ts';
import { blendedForecast, metOffice } from './fixtures.ts';
import { BOB_TOKEN, type Harness } from './harness.ts';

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
