import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const json = (file) => JSON.parse(readFileSync(`target/${file}`));
const { TOKEN } = json('token.json');
const { name } = json('deploy/wrangler.json');
const origin = process.argv[2];
assert.ok(
  new RegExp(`^https://${name}[.][a-z0-9-]+[.]workers[.]dev$`).test(origin),
);
const hashes = {};
for (const size of ['small', 'large']) {
  hashes[size] = createHash('sha256')
    .update(readFileSync(`target/${size}-1.json`))
    .digest('hex');
}
const post = (path, auth = true) =>
  fetch(origin + path, {
    method: 'POST',
    headers: auth ? { authorization: `Bearer ${TOKEN}` } : {},
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
const run = async (size, mode, round) => {
  const path = mode === 'ping' ? '/ping' : `/${size}/${mode}`;
  const start = performance.now();
  const res = await post(path);
  const text = await res.text();
  const ms = performance.now() - start;
  if (!res.ok) throw Error(`${path} ${res.status} ${text.slice(0, 100)}`);
  const { hash, colo, cores, us, bytes, allocator } = JSON.parse(text);
  if (mode !== 'ping') assert.equal(hash, hashes[size], path);
  if (['1', '2', '4'].includes(mode)) {
    assert.equal(us.length, 3);
    assert.equal(allocator, process.argv[3] ?? 'musl');
  }
  const row = { size, mode, round, ms, colo, cores, us, bytes, allocator };
  if (round === -2) console.log(row);
  appendFileSync('target/samples.jsonl', `${JSON.stringify(row)}\n`);
};
const check = await post('/small/4', false);
assert.equal(check.status, 404);
await check.text();
writeFileSync('target/samples.jsonl', '', { flag: 'wx' });
await run('small', 'ping', -2);
await run('small', 'wasm', -2);
try {
  await run('small', '4', -2);
  const modes = ['ping', 'wasm', '1', '2', '4', 'batch'];
  for (let round = -1; round < 36; round++) {
    for (const size of round % 2 === 0
      ? ['small', 'large']
      : ['large', 'small']) {
      for (let i = 0; i < modes.length; i++) {
        await run(size, modes[(i + round + 1) % modes.length], round);
      }
    }
    if (round % 6 === 5) console.log('Completed', round + 1, 'rounds');
  }
} finally {
  const res = await post('/stop');
  console.log('Stop', res.status, (await res.text()).slice(0, 60));
}
