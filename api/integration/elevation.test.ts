import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpResponse, http } from 'msw/http';
import { encodeGeometry } from '../src/rides/geometry.ts';
import type { Route } from '../src/routes/model.ts';
import { groundRoute } from '../test/fixtures/ground.ts';
import { BOB_TOKEN, createHarness, type Harness } from './harness.ts';

const endpoint = 'https://api.open-meteo.com/v1/elevation';
const heights = Array.from({ length: 100 }, (_, i) => i - 2);
const integration = (name: string, run: (h: Harness) => Promise<void>) =>
  test(name, { timeout: 30000 }, async () => {
    const h = await createHarness();
    try {
      await run(h);
    } finally {
      await h.dispose();
      assert.deepEqual(h.unexpected, []);
      assert.deepEqual(h.handlerErrors, []);
    }
  });
const save = async (
  h: Harness,
  geometry: Route['geometry'],
  owner = 'alice',
) => {
  const route = { ...groundRoute(), geometry };
  const db = await h.runtime.getD1Database('ROUTES_DB');
  await db
    .prepare(
      'INSERT INTO routes (owner_id, id, name, created_at, route_json) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(owner, route.id, route.name, route.createdAt, JSON.stringify(route))
    .run();
  return route.id;
};
const line = (longitude = -0.1) =>
  encodeGeometry([
    { latitude: 51.5, longitude },
    { latitude: 51.52, longitude },
  ]);
const read = (h: Harness, id: string, token?: string | null) =>
  h.send(`/routes/${id}/elevation`, token === undefined ? {} : { token });
const code = async (response: { json: () => Promise<unknown> }) =>
  ((await response.json()) as { error: { code: string } }).error.code;
const cached = async (h: Harness) =>
  (await (await h.runtime.getKVNamespace('WEATHER_CACHE')).list()).keys;

integration(
  'elevation is fetched once for a line, kept without an expiry and shared between riders',
  async (h) => {
    h.use(http.get(endpoint, () => HttpResponse.json({ elevation: heights })));
    const id = await save(h, line());
    const response = await read(h, id);
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      routeId: string;
      version: number;
      elevation: { heightsM: number[]; attribution: { text: string } };
    };
    assert.equal(body.routeId, id);
    assert.equal(body.version, 1);
    assert.deepEqual(body.elevation.heightsM, heights);
    assert.match(body.elevation.attribution.text, /Open-Meteo.*Copernicus/);

    const sent = new URL(h.requests[0]?.url ?? '').searchParams;
    const latitudes = sent.get('latitude')?.split(',') ?? [];
    assert.equal(latitudes.length, 100);
    assert.equal(sent.get('longitude')?.split(',').length, 100);
    assert.equal(latitudes[0], '51.50000');
    assert.equal(latitudes[99], '51.52000');

    const [entry, ...others] = await cached(h);
    assert.equal(others.length, 0);
    assert.equal(entry?.expiration, undefined);
    assert.ok(!entry?.name.includes(id));

    const copy = await save(h, line(), 'bob');
    assert.equal((await read(h, copy, BOB_TOKEN)).status, 200);
    assert.equal((await read(h, id)).status, 200);
    assert.equal(h.requests.length, 1);
  },
);

integration(
  'a route with no line has no elevation, and private or disabled reads never reach the provider',
  async (h) => {
    const bare = await save(h, null);
    const response = await read(h, bare);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      routeId: bare,
      version: 1,
      elevation: null,
    });
    const id = await save(h, line());
    assert.equal((await read(h, id, null)).status, 401);
    assert.equal((await read(h, id, BOB_TOKEN)).status, 404);
    await h.restart({ ELEVATION_MODE: 'off' });
    const disabled = await read(h, id);
    assert.equal(disabled.status, 503);
    assert.equal(await code(disabled), 'ELEVATION_DISABLED');
    assert.equal(h.requests.length, 0);
  },
);

integration(
  'a failed or short answer is a 503 that caches nothing, and the next read recovers',
  async (h) => {
    const id = await save(h, line());
    for (const answer of [
      () => new HttpResponse(null, { status: 429 }),
      () => HttpResponse.json({ elevation: heights.slice(1) }),
      () => HttpResponse.json({ elevation: [null, ...heights.slice(1)] }),
    ]) {
      h.use(http.get(endpoint, answer));
      const response = await read(h, id);
      assert.equal(response.status, 503);
      assert.equal(await code(response), 'ELEVATION_UNAVAILABLE');
      assert.deepEqual(await cached(h), []);
    }
    h.use(http.get(endpoint, () => HttpResponse.json({ elevation: heights })));
    assert.equal((await read(h, id)).status, 200);

    const kv = await h.runtime.getKVNamespace('WEATHER_CACHE');
    const [entry] = await cached(h);
    assert.ok(entry);
    await kv.put(entry.name, '{broken');
    const repaired = (await (await read(h, id)).json()) as {
      elevation: { heightsM: number[] };
    };
    assert.deepEqual(repaired.elevation.heightsM, heights);
  },
);
