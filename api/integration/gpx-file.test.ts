import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGeometry, encodeGeometry } from '../src/rides/geometry.ts';
import type { Route } from '../src/routes/model.ts';
import { groundRoute } from '../test/fixtures/ground.ts';
import { BOB_TOKEN, createHarness } from './harness.ts';

test('a route downloads as a GPX file named after it, for its owner only', {
  timeout: 30000,
}, async () => {
  const h = await createHarness();
  try {
    const db = await h.runtime.getD1Database('ROUTES_DB');
    const save = async (changes: Partial<Route>) => {
      const route = { ...groundRoute(), ...changes };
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
      return route.id;
    };
    const read = (id: string, token?: string | null) =>
      h.send(`/routes/${id}/gpx`, token === undefined ? {} : { token });

    const points = [
      { latitude: 51.5, longitude: -0.1 },
      { latitude: 51.52, longitude: -0.12 },
    ];
    const name = 'Café "Loop" (A & B)';
    const id = await save({ name, geometry: encodeGeometry(points) });
    const response = await read(id);
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get('content-type'),
      'application/gpx+xml; charset=utf-8',
    );
    assert.equal(
      response.headers.get('content-disposition'),
      `attachment; filename="route.gpx"; filename*=UTF-8''Caf%C3%A9%20%22Loop%22%20%28A%20%26%20B%29.gpx`,
    );
    const gpx = await response.text();
    assert.match(gpx, /<name>Café &quot;Loop&quot; \(A &amp; B\)<\/name>/);

    const again = await h.send('/routes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/gpx+xml' },
      body: gpx,
    });
    assert.equal(again.status, 201);
    const { route } = (await again.json()) as {
      route: { id: string; name: string };
    };
    assert.equal(route.name, name);
    const copy = (await (
      await h.send(`/routes/${route.id}/geometry`)
    ).json()) as { geometry: NonNullable<Route['geometry']> };
    assert.deepEqual(decodeGeometry(copy.geometry), points);

    assert.equal((await read(id, null)).status, 401);
    assert.equal((await read(id, BOB_TOKEN)).status, 404);
    const bare = await read(await save({ geometry: null }));
    assert.equal(bare.status, 404);
    assert.equal(
      ((await bare.json()) as { error: { code: string } }).error.code,
      'GEOMETRY_UNAVAILABLE',
    );
  } finally {
    await h.dispose();
    assert.deepEqual(h.unexpected, []);
    assert.deepEqual(h.handlerErrors, []);
  }
});
