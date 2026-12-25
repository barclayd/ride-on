import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScoreChange } from '../src/recommendations/score-changes.ts';
import type { Route } from '../src/routes/model.ts';
import type { TrackedDeparture } from '../src/tracking/departures.ts';
import type { Candidate } from '../src/tracking/model.ts';
import type { publicTracking } from '../src/tracking/store.ts';
import { first, upload } from './client.ts';
import { metOffice } from './fixtures.ts';
import { createHarness, type Harness } from './harness.ts';

type Departure = Candidate & {
  recommendationRef: string;
  scoreChange?: ScoreChange | null;
};
type Entry = {
  routeId: string;
  rank?: number;
  best: Departure | null;
  alternatives: Departure[];
  trackedDeparture?: TrackedDeparture;
  betterDeparture?: Departure | null;
  verdict: { status: string };
  departuresAssessed: number;
};
type Recommendations = {
  rankings: Entry[];
  unranked: Entry[];
  recommendation: { routeId: string; kind: string } | null;
  minimumStandardsStatus: string;
  days: { date: string; best: Departure | null }[];
  weather: {
    refreshAt: string | null;
    quality: { refreshAfterSeconds: number };
  };
};
export type Tracked = {
  ride: ReturnType<typeof publicTracking>;
  trackingVersion: number;
  activeTrackedRideId: string | null;
};
export const json = async <T>(r: { json(): Promise<unknown> }) =>
  (await r.json()) as T;
export const run = (name: string, fn: (h: Harness) => Promise<void>) =>
  test(name, { timeout: 60_000 }, async () => {
    const h = await createHarness();
    try {
      await fn(h);
    } finally {
      await h.dispose();
      assert.deepEqual(h.unexpected, []);
      assert.deepEqual(h.handlerErrors, []);
    }
  });
export const settings = {
  timeZone: 'Europe/London',
  weather: { mode: 'strict', providerId: 'met-office' },
  forecast: { representation: 'deterministic', freshnessBasis: 'model-run' },
};
export const setup = async (h: Harness) => {
  h.use(metOffice());
  assert.equal(
    (
      await h.send('/users', {
        body: JSON.stringify({ displayName: 'Rider', settings }),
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
  token?: string,
) => {
  const r = await h.send('/recommendations', {
    token,
    body: JSON.stringify({
      ...settings,
      routeIds,
      date: '2026-10-10',
      ...extra,
    }),
  });
  assert.equal(r.status, 200, await r.clone().text());
  return json<Recommendations>(r);
};
export const track = async (h: Harness, ref: string, previous?: Tracked) => {
  const r = await h.send('/tracked-rides', {
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({
      recommendationRef: ref,
      expectedTrackingVersion: previous?.trackingVersion ?? 0,
      replaceTrackedRideId: previous?.activeTrackedRideId ?? null,
    }),
  });
  assert.equal(r.status, 201, await r.clone().text());
  return json<Tracked>(r);
};
export const seed = async (h: Harness) => {
  const route = await setup(h);
  const initial = await recommend(h, [route.id], {
    riding: { window: { start: '09:00', end: '12:00' } },
  });
  const pick = first(initial.rankings).best;
  assert.ok(pick);
  return { route, pick, plan: await track(h, pick.recommendationRef) };
};
export const clearCache = async (h: Harness) => {
  const kv = await h.runtime.getKVNamespace('WEATHER_CACHE');
  for (const key of (await kv.list()).keys) await kv.delete(key.name);
};
export const routeEntry = (result: Recommendations, id: string) => {
  const entry = [...result.rankings, ...result.unranked].find(
    (r) => r.routeId === id,
  );
  assert.ok(entry);
  return entry;
};
export const modifyRoute = async (
  h: Harness,
  id: string,
  edit: (route: Route) => Route,
) => {
  const db = await h.runtime.getD1Database('ROUTES_DB');
  const row = await db
    .prepare('SELECT route_json FROM routes WHERE owner_id = ? AND id = ?')
    .bind('alice', id)
    .first<{ route_json: string }>();
  assert.ok(row);
  await db
    .prepare(
      'UPDATE routes SET route_json = ?,version = version + 1 WHERE owner_id = ? AND id = ?',
    )
    .bind(
      JSON.stringify(edit(JSON.parse(row.route_json) as Route)),
      'alice',
      id,
    )
    .run();
};
export const all = { rain: true, wind: true, cold: true, betterTime: true };
