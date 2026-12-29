// Paired warm requests against the production reference and release Wasm.
// Run from api/. Both Workers use local D1, KV and simulated Apple responses.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { exportPKCS8, generateKeyPair } from 'jose';
import { HttpResponse, http } from 'msw/http';
import { gpx, request, weather } from '../../evaluation/rust-api/fixture.mjs';
import { createHarness } from '../integration/harness.ts';
import { baseline } from './baseline.ts';

const source = process.argv[2];
const rounds = Number(process.argv[3] ?? 30);
assert(
  source && Number.isSafeInteger(rounds) && rounds > 0,
  'Supply the reference api/src path and optional round count.',
);
const reverse = process.argv.includes('--reverse');
const output = reverse
  ? 'rust/target/worker-reverse.csv'
  : 'rust/target/worker-timings.csv';
writeFileSync(output, 'workload,round,first,typescript_ms,rust_ms\n');
// Identical route UUIDs also exercise the same final tie breaker. Only
// change this allocation in the two in-memory test bundles.
const ids = {
  name: 'fixture-identifiers',
  setup(build) {
    build.onLoad({ filter: /routes\/gpx\.ts$/ }, ({ path }) => {
      const text = readFileSync(path, 'utf8');
      const anchor = 'const id = crypto.randomUUID();';
      assert.equal(text.split(anchor).length, 2);
      return {
        loader: 'ts',
        contents: text.replace(
          anchor,
          "const id = '00000000-0000-4000-8000-' + embeddedName.split(' ').at(-1).padStart(12, '0');",
        ),
      };
    });
  },
};
const keys = await generateKeyPair('ES256', { extractable: true });
const env = {
  APPLE_WEATHER_CONFIG_JSON: JSON.stringify({
    teamId: 'TESTTEAM01',
    keyId: 'TESTKEY001',
    serviceId: 'cc.ride-on.benchmark',
    privateKey: await exportPKCS8(keys.privateKey),
  }),
};
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    (sorted[Math.floor((values.length - 1) / 2)] +
      sorted[Math.floor(values.length / 2)]) /
    2
  );
};
const p95 = (values) =>
  values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];

async function compare(workers, label, path, body, n = rounds) {
  const values = [[], []];
  let reference;
  // Populate both caches and warm the JIT outside the timers.
  for (let round = -3; round < n; round++) {
    const first = round & 1;
    for (const index of [first, 1 - first]) {
      const h = workers[index];
      const before = h.requests.length;
      const start = performance.now();
      const res = await h.send(path, { body });
      const text = await res.text();
      const elapsed = performance.now() - start;
      assert.equal(res.status, 200, label);
      if (body && !body.includes('"displayOnly":true')) {
        const db = await h.runtime.getD1Database('ROUTES_DB');
        await db
          .prepare("DELETE FROM tracking_contexts WHERE owner_id = 'alice'")
          .run();
      }
      if (round === -3) continue;
      assert.equal(
        h.requests.length,
        before,
        'Warm request fetched an upstream forecast',
      );
      const result = JSON.parse(
        text.replace(
          /"recommendation(Ref|Id)":"[0-9a-f-]{36}"/g,
          '"recommendation$1":"uuid"',
        ),
      );
      if (body)
        assert.equal(result.rankings.length, JSON.parse(body).routeIds.length);
      reference ??= result;
      assert(
        isDeepStrictEqual(result, reference),
        `${label} changed the response`,
      );
      if (round >= 0) values[index].push(elapsed);
    }
    if (round >= 0)
      appendFileSync(
        output,
        `${[
          label,
          round + 1,
          first ? 'rust' : 'ts',
          ...values.map((v) => v.at(-1).toFixed(3)),
        ].join(',')}\n`,
      );
  }
  const [old, current] = values;
  const paired = old.map((v, i) => v - current[i]);
  console.log(
    label,
    'rounds',
    n,
    'median ms',
    ...values.map((v) => median(v).toFixed(2)),
    'p95',
    ...values.map((v) => p95(v).toFixed(2)),
    'median paired saving ms',
    median(paired).toFixed(2),
    'wins',
    paired.filter((x) => x > 0).length,
  );
}

for (const varied of [false, true]) {
  const workers = [];
  try {
    let routeIds;
    const variants = [[...baseline(source).plugins, ids], [ids]];
    for (const index of reverse ? [1, 0] : [0, 1]) {
      const plugins = variants[index];
      const h = await createHarness(env, { plugins });
      workers[index] = h;
      h.use(
        http.get(
          'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
          ({ params }) => HttpResponse.json(weather(params, varied)),
        ),
      );
      const imported = [];
      for (let i = 0; i < 12; i++) {
        const res = await h.send('/routes', {
          contentType: 'application/gpx+xml',
          body: gpx(i, varied),
        });
        assert.equal(res.status, 201);
        imported.push((await res.json()).route.id);
      }
      routeIds ??= imported;
      assert.deepEqual(imported, routeIds);
    }
    if (!varied) {
      await compare(workers, 'health', '/health', undefined, rounds * 4);
      await compare(workers, 'library', '/routes');
    }
    for (const [count, dense] of [
      [3, false],
      [12, false],
      [12, true],
    ]) {
      if (dense && !varied) continue;
      const label =
        (varied ? 'varied-' : 'steady-') + (dense ? 'dense' : count);
      await compare(
        workers,
        label,
        '/recommendations',
        JSON.stringify(request(routeIds, varied, count, dense)),
      );
    }
    for (const h of workers) {
      assert.equal(h.unexpected.length, 0);
      assert.equal(h.handlerErrors.length, 0);
    }
  } finally {
    await Promise.all(workers.map((h) => h.dispose()));
  }
}
