import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Route } from '../src/routes/model.ts';
import type { Candidate } from '../src/tracking/model.ts';
import type { publicTracking } from '../src/tracking/store.ts';
import { upload } from './client.ts';
import { metOffice } from './fixtures.ts';
import { createHarness, type Harness } from './harness.ts';

export type Ride = ReturnType<typeof publicTracking>;
export type Mutation = {
  ride: Ride;
  trackingVersion: number;
  activeTrackedRideId: string | null;
  outcome: string;
  replayed: boolean;
};
export type Referenced = Candidate & {
  recommendationRef: string;
  trackingAvailability: string;
};
type Recommendation = {
  rankings: { routeId: string; best: Referenced; alternatives: Referenced[] }[];
  days: {
    date: string;
    recommendedRouteId: string | null;
    best: Referenced | null;
  }[];
};
export const json = async <T>(response: { json(): Promise<unknown> }) =>
  (await response.json()) as T;
export const integration = (name: string, run: (h: Harness) => Promise<void>) =>
  test(name, { timeout: 60_000 }, async () => {
    const h = await createHarness();
    try {
      await run(h);
    } finally {
      await h.dispose();
      assert.deepEqual(h.unexpected, []);
      assert.deepEqual(h.handlerErrors, []);
    }
  });
export const settings = {
  weather: { mode: 'strict', providerId: 'met-office' },
  forecast: { representation: 'deterministic', freshnessBasis: 'model-run' },
};
export const setup = async (h: Harness) => {
  h.use(metOffice());
  assert.equal(
    (
      await h.send('/users', {
        body: JSON.stringify({ displayName: 'Test rider', settings }),
      })
    ).status,
    201,
  );
  return upload(h);
};
export const recommend = async (
  h: Harness,
  routeIds: string[],
  extra: Record<string, unknown> = {},
) => {
  const response = await h.send('/recommendations', {
    body: JSON.stringify({ routeIds, date: '2026-10-10', ...extra }),
  });
  assert.equal(response.status, 200);
  return json<Recommendation>(response);
};
export const track = (
  h: Harness,
  ref: string,
  version = 0,
  replace: string | null = null,
  key = crypto.randomUUID(),
) =>
  h.send('/tracked-rides', {
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify({
      recommendationRef: ref,
      expectedTrackingVersion: version,
      replaceTrackedRideId: replace,
    }),
  });
export const clearCache = async (h: Harness) => {
  const kv = await h.runtime.getKVNamespace('WEATHER_CACHE');
  for (const key of (await kv.list()).keys) await kv.delete(key.name);
};
export const editRoute = async (h: Harness, id: string, scale = 1.1) => {
  const db = await h.runtime.getD1Database('ROUTES_DB');
  const row = await db
    .prepare('SELECT route_json FROM routes WHERE owner_id = ? AND id = ?')
    .bind('alice', id)
    .first<{ route_json: string }>();
  assert.ok(row);
  const route = JSON.parse(row.route_json) as Route;
  const changed = {
    ...route,
    name: 'Edited course',
    sourceHash: 'a'.repeat(64),
    geometry: null,
    distanceM: route.distanceM * scale,
    legs: route.legs.map((leg) => ({
      ...leg,
      fromM: leg.fromM * scale,
      toM: leg.toM * scale,
    })),
    weatherLocations: route.weatherLocations.map((l) => ({
      ...l,
      distanceM: l.distanceM * scale,
    })),
  };
  await db
    .prepare(
      'UPDATE routes SET route_json = ?,version = version + 1 WHERE owner_id = ? AND id = ?',
    )
    .bind(JSON.stringify(changed), 'alice', id)
    .run();
};
