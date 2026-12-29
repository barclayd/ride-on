// Run from evaluation/rust-api with api/ dependencies installed. No live calls.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { ALICE_TOKEN, createHarness } from '../../api/integration/harness.ts';
import { gpx, modes, orders, request, weather } from './fixture.mjs';
import { experiment } from './worker.mjs';

const requireApi = createRequire(
  new URL('../../api/package.json', import.meta.url),
);
const { exportPKCS8, generateKeyPair } = requireApi('jose');
const { http, HttpResponse } = requireApi('msw/http');
const smoke = process.argv.includes('--smoke');
const rounds = smoke ? 1 : 30;
const results = 'target/http.csv';
writeFileSync(
  results,
  'case,round,order,mode,wall,engine,search,kernel,inputBytes,departures,legs,responseBytes,hash\n',
);

async function seed(h, varied) {
  h.use(
    http.get(
      'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
      ({ params }) => HttpResponse.json(weather(params, varied)),
    ),
  );
  const ids = [];
  for (let r = 0; r < 12; r++) {
    const res = await h.send('/routes', {
      contentType: 'application/gpx+xml',
      body: gpx(r, varied),
    });
    assert.equal(res.status, 201);
    ids.push((await res.json()).route.id);
  }
  return ids;
}

async function workload(harnesses, ids, varied, routes, dense = false) {
  const name = `${varied ? 'varied' : 'steady'}-${dense ? 'dense' : routes}`;
  const body = JSON.stringify(request(ids, varied, routes, dense));
  let expected, reference, control;
  async function run(mode, round, order) {
    const h = harnesses[mode];
    const count = h.requests.length;
    const verify = round === -1;
    const headers = {
      Authorization: `Bearer ${ALICE_TOKEN}`,
      'Content-Type': 'application/json',
    };
    if (verify) headers['x-verify'] = 'yes';
    const start = performance.now();
    const res = await h.runtime.dispatchFetch(
      'https://api.ride-on.test/recommendations',
      { method: 'POST', body, headers },
    );
    const raw = await res.text();
    const wall = performance.now() - start;
    if (res.status !== 200)
      throw Error(`${mode} ${res.status}: ${raw.slice(0, 500)}`);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    await db
      .prepare("DELETE FROM tracking_contexts WHERE owner_id = 'alice'")
      .run();
    if (round === -2) return; // Populate each local cache.
    assert.equal(h.requests.length, count, 'Warm request contacted a provider');
    const stable = raw.replace(
      /"recommendation(Ref|Id)":"[0-9a-f-]{36}"/g,
      '"recommendation$1":"uuid"',
    );
    if (verify) {
      const { candidates, batches, data } = JSON.parse(stable);
      assert.equal(data.rankings.length, routes);
      assert.equal(candidates.length, routes * (routes === 3 ? 1 : 5));
      assert.ok(
        candidates.every(
          (group) => group.length && group.every((c) => c.status === 'ranked'),
        ),
      );
      reference ??= candidates;
      assert.deepStrictEqual(candidates, reference);
      expected ??= JSON.stringify(data);
      assert.ok(expected === JSON.stringify(data), 'Public response differs');
      if (mode === 'packed') control = batches;
      if (mode === 'wasm') {
        for (const [i, { input, output }] of batches.entries()) {
          assert.deepEqual(input, control[i].input);
          const values = control[i].output;
          assert.equal(output.length, values.length);
          for (const [j, x] of output.entries()) {
            const y = values[j];
            assert.ok(
              Number.isFinite(x) &&
                Number.isFinite(y) &&
                Math.abs(x - y) <= 1e-10 * Math.max(1, Math.abs(y)),
              'JS/Wasm totals differ',
            );
          }
        }
        assert.equal(batches.length, candidates.length);
        const arrays = batches.flatMap(({ input, output }) => [
          input.length,
          ...input,
          ...output,
        ]);
        writeFileSync(`target/${name}.bin`, new Float64Array(arrays));
      }
      return;
    }
    assert.ok(
      stable === expected,
      `${name} ${mode} response differs at round ${round}`,
    );
    const m = JSON.parse(res.headers.get('x-benchmark'));
    assert.equal(m.departures, reference.flat().length);
    assert.ok(m.legs && (mode === 'current' ? m.bytes === 0 : m.bytes > 0));
    if (round < 1) return;
    const hash = createHash('sha256').update(stable).digest('hex').slice(0, 16);
    appendFileSync(
      results,
      `${[
        name,
        round,
        order,
        mode,
        wall.toFixed(3),
        m.engine,
        m.search,
        m.kernel,
        m.bytes,
        m.departures,
        m.legs,
        Buffer.byteLength(raw),
        hash,
      ].join(',')}\n`,
    );
  }
  for (const round of [-2, -1, 0, 0, 0])
    for (const mode of modes) await run(mode, round);
  console.log(name, reference.flat().length, 'candidates matched');
  // Each implementation runs first, second and last equally often.
  for (let n = 0; n < rounds; n++) {
    for (const [order, index] of orders[n % orders.length].entries())
      await run(modes[index], n + 1, order + 1);
  }
}

const keys = await generateKeyPair('ES256', { extractable: true });
const settings = {
  APPLE_WEATHER_CONFIG_JSON: JSON.stringify({
    teamId: 'TESTTEAM01',
    keyId: 'TESTKEY001',
    serviceId: 'cc.ride-on.benchmark',
    privateKey: await exportPKCS8(keys.privateKey),
  }),
};
for (const varied of [false, true]) {
  const harnesses = {};
  try {
    let ids;
    for (const mode of modes) {
      const h = await createHarness(settings, experiment(mode));
      harnesses[mode] = h;
      const imported = await seed(h, varied);
      ids ??= imported;
      assert.deepEqual(ids, imported);
    }
    await workload(harnesses, ids, varied, 3);
    await workload(harnesses, ids, varied, 12);
    if (varied) await workload(harnesses, ids, varied, 12, true);
    for (const h of Object.values(harnesses)) {
      assert.deepEqual(h.unexpected, []);
      assert.deepEqual(h.handlerErrors, []);
    }
  } finally {
    await Promise.all(Object.values(harnesses).map((h) => h.dispose()));
  }
}
