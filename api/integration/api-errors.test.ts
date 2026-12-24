import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpResponse } from 'msw/http';
import { z } from 'zod';
import { integration } from './api-helpers.ts';
import { first, recommendMetOffice as recommend, upload } from './client.ts';
import {
  hourlyForecast,
  MET_OFFICE_HOURLY,
  metOffice,
  routeGpx,
} from './fixtures.ts';
import { BOB_TOKEN, createHarness, RIDE_DATE, WEATHER_KEY } from './harness.ts';

for (const [status, code] of [
  [401, 'unauthorized'],
  [429, 'rate-limited'],
  [503, 'upstream-unavailable'],
] as const) {
  integration(
    `Met Office ${status} is explicit, sanitized, not cached, and can recover on a later request`,
    async (h) => {
      h.use(
        metOffice(
          () =>
            new HttpResponse(`Upstream echoed ${WEATHER_KEY}`, {
              status,
              headers: { 'Retry-After': '42' },
            }),
        ),
      );
      const route = await upload(h);
      const failed = await recommend(h, [route.id]);
      assert.equal(failed.recommendedRouteId, null);
      assert.equal(first(failed.unranked).status, 'unassessable');
      assert.equal(
        failed.weather.locations.every((location) =>
          location.issues.some((issue) => issue.code === code),
        ),
        true,
      );
      assert.ok(!JSON.stringify(failed).includes(WEATHER_KEY));
      assert.equal(
        (await (await h.runtime.getKVNamespace('WEATHER_CACHE')).list()).keys
          .length,
        0,
      );
      if (status !== 503) assert.ok(h.requests.length <= 4);
      if (status === 429)
        assert.equal(
          first(first(failed.weather.locations).issues).retryAfterSeconds,
          42,
        );
      const calls = h.requests.length;
      h.use(metOffice());
      const recovered = await recommend(h, [route.id]);
      assert.equal(recovered.recommendedRouteId, route.id);
      assert.ok(h.requests.length > calls);
    },
  );
}

integration(
  'redirects are rejected in the Workers runtime without forwarding the weather key',
  async (h) => {
    h.use(
      metOffice(
        () =>
          new HttpResponse(null, {
            status: 302,
            headers: { Location: 'https://untrusted.example/steal-key' },
          }),
      ),
    );
    const route = await upload(h);
    const result = await recommend(h, [route.id]);
    assert.equal(result.recommendedRouteId, null);
    assert.ok(h.requests.length > 0);
    assert.equal(
      h.requests.every((request) =>
        request.url.startsWith(`${MET_OFFICE_HOURLY}?`),
      ),
      true,
    );
  },
);

for (const scenario of [
  'invalid-json',
  'wrong-units',
  'too-distant',
] as const) {
  integration(
    `${scenario} weather cannot produce a recommendation`,
    async (h) => {
      h.use(
        metOffice(({ request }) => {
          if (scenario === 'invalid-json')
            return new HttpResponse('{not-json', {
              headers: { 'Content-Type': 'application/json' },
            });
          const forecast = hourlyForecast(request, {
            offsetLatitude: scenario === 'too-distant' ? 1 : 0,
          });
          if (scenario === 'wrong-units')
            first(forecast.parameters).screenTemperature.unit.symbol.type = 'F';
          return HttpResponse.json(forecast);
        }),
      );
      const route = await upload(h);
      const result = await recommend(h, [route.id]);
      assert.equal(result.recommendedRouteId, null);
      assert.equal(result.rankings.length, 0);
      const codes = result.weather.locations.flatMap((location) =>
        location.issues.map((issue) => issue.code),
      );
      assert.ok(
        codes.includes(
          scenario === 'too-distant' ? 'outside-coverage' : 'invalid-response',
        ),
      );
    },
  );
}

integration(
  'KV corruption is repaired, retrieval TTL expires, and a stale model is never rescued by cache',
  async (h) => {
    h.use(metOffice());
    const route = await upload(h);
    await recommend(h, [route.id]);
    const initialCalls = h.requests.length;
    const kv = await h.runtime.getKVNamespace('WEATHER_CACHE');
    const entry = first((await kv.list()).keys);
    await kv.put(entry.name, '{broken');
    const repaired = await recommend(h, [route.id]);
    assert.equal(repaired.recommendedRouteId, route.id);
    assert.deepEqual(repaired.weather.cache, { hits: 5, misses: 1 });
    assert.equal(h.requests.length, initialCalls + 1);
    await h.restart({ TEST_NOW: '2026-10-09T12:21:00.000Z' });
    const retained = await recommend(h, [route.id]);
    assert.deepEqual(retained.weather.cache, { hits: 6, misses: 0 });
    assert.equal(retained.recommendedRouteId, route.id);
    await h.restart({ TEST_NOW: '2026-10-09T18:01:00.000Z' });
    const stale = await recommend(h, [route.id]);
    assert.equal(stale.recommendedRouteId, null);
    assert.equal(stale.weather.cache.hits, 0);
    assert.equal(
      stale.weather.locations.every((location) =>
        location.issues.some((issue) => issue.code === 'stale-data'),
      ),
      true,
    );
  },
);

integration(
  'auth and D1 ownership prevent another rider from listing or recommending a route without spending weather quota',
  async (h) => {
    const route = await upload(h);
    assert.equal((await h.send('/routes', { token: null })).status, 401);
    assert.equal(
      (
        await h.send('/recommendations', {
          token: 'incorrect-token-that-is-long-enough',
          body: '{}',
        })
      ).status,
      401,
    );
    const geometry = await h.send(`/routes/${route.id}/geometry`, {
      token: BOB_TOKEN,
    });
    assert.equal(geometry.status, 404);
    const listed = await h.send('/routes', { token: BOB_TOKEN });
    assert.equal(listed.status, 200);
    assert.equal(
      z.object({ routes: z.array(z.unknown()) }).parse(await listed.json())
        .routes.length,
      0,
    );
    const requested = await h.send('/recommendations', {
      token: BOB_TOKEN,
      body: JSON.stringify({ routeIds: [route.id], date: RIDE_DATE }),
    });
    assert.equal(requested.status, 404);
    assert.deepEqual((await requested.json()) as object, {
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: 'One or more routes were not found.',
      },
    });
    assert.equal(h.requests.length, 0);
  },
);

integration(
  'invalid GPX and invalid recommendation inputs fail before database writes or upstream requests',
  async (h) => {
    for (const body of [
      '<broken>',
      routeGpx('Invalid').replace('lat="51.2"', 'lat="NaN"'),
    ]) {
      assert.equal(
        (await h.send('/routes', { body, contentType: 'application/gpx+xml' }))
          .status,
        422,
      );
    }
    const db = await h.runtime.getD1Database('ROUTES_DB');
    assert.equal(
      await db
        .prepare('SELECT count(*) AS count FROM routes')
        .first<number>('count'),
      0,
    );
    const route = await upload(h);
    for (const changes of [
      { date: '2026-02-30' },
      { timeZone: 'Missing/Zone' },
      { preferences: { minimumStandards: { minimumTemprature: 15 } } },
      { riding: { averageSpeedKph: 0 } },
    ]) {
      const response = await h.send('/recommendations', {
        body: JSON.stringify({
          routeIds: [route.id],
          date: RIDE_DATE,
          ...changes,
        }),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(
      (await h.send('/recommendations', { body: 'x'.repeat(65_000) })).status,
      413,
    );
    assert.equal(h.requests.length, 0);
  },
);

integration(
  'an impossible daylight ride and an unconfigured provider never make weather requests',
  async (h) => {
    const route = await upload(h);
    const past = await recommend(h, [route.id], { date: '2026-10-08' });
    assert.equal(past.recommendedRouteId, null);
    assert.equal(first(past.unranked).status, 'no_feasible_departure');
    const absent = await recommend(h, [route.id], {
      weather: { mode: 'strict', providerId: 'unconfigured-source' },
    });
    assert.equal(absent.recommendedRouteId, null);
    assert.equal(
      first(first(absent.weather.locations).issues).code,
      'not-configured',
    );
    assert.equal(h.requests.length, 0);
  },
);

integration(
  'multipart GPX import preserves the supplied name and rejects ambiguous multi-file uploads atomically',
  async (h) => {
    const multipart = async (count: number) => {
      const form = new FormData();
      for (let index = 0; index < count; index++)
        form.append(
          'file',
          new File([routeGpx('Embedded name')], `route-${index}.gpx`, {
            type: 'application/gpx+xml',
          }),
        );
      form.set('name', "Afternoon ride'); DROP TABLE routes; --");
      const encoded = new Request('https://upload.test', {
        method: 'POST',
        body: form,
      });
      const contentType = encoded.headers.get('Content-Type');
      assert.ok(contentType);
      return h.send('/routes', { body: await encoded.text(), contentType });
    };
    assert.equal((await multipart(2)).status, 400);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    assert.equal(
      await db
        .prepare('SELECT count(*) AS count FROM routes')
        .first<number>('count'),
      0,
    );
    const accepted = await multipart(1);
    assert.equal(accepted.status, 201);
    const body = z
      .object({ route: z.object({ name: z.string() }) })
      .parse(await accepted.json());
    assert.equal(body.route.name, "Afternoon ride'); DROP TABLE routes; --");
    assert.equal(
      await db
        .prepare('SELECT count(*) AS count FROM routes')
        .first<number>('count'),
      1,
    );
    assert.equal(h.requests.length, 0);
  },
);

// Deliberately bypass the normal zero-unhandled-request teardown to test the guard itself.
test('an absent MSW handler is recorded and denied rather than reaching the real weather service', {
  timeout: 15_000,
}, async () => {
  const h = await createHarness();
  try {
    const route = await upload(h);
    const result = await recommend(h, [route.id]);
    assert.equal(result.recommendedRouteId, null);
    assert.equal(h.unexpected.length, 6);
    assert.ok(
      h.unexpected.every((request) =>
        request.startsWith(`GET ${MET_OFFICE_HOURLY}?`),
      ),
    );
    assert.deepEqual(h.handlerErrors, []);
  } finally {
    await h.dispose();
  }
});
