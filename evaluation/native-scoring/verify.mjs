import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(`target/${name}`);
const {
  instance: { exports: w },
} = await WebAssembly.instantiate(
  read('wasm32-unknown-unknown/release/native_scoring.wasm'),
);
function check(a, b, path) {
  if (a === b) return;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
    assert.fail(
      `${path} expected ${JSON.stringify(a)} got ${JSON.stringify(b)}`,
    );
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), path);
  for (const k in a) check(a[k], b[k], `${path}.${k}`);
}
for (const size of ['small', 'large']) {
  const input = read(`${size}.bin`);
  const ptr = w.reserve(input.length);
  new Uint8Array(w.memory.buffer, ptr, input.length).set(input);
  const n = w.score();
  const output = Buffer.from(w.memory.buffer, w.output(), n);
  const oracle = JSON.parse(read(`${size}-oracle.json`));
  check(oracle, JSON.parse(output), `${size}.wasm`);
  for (const threads of [1, 2, 4]) {
    const bytes = read(`${size}-${threads}.json`);
    check(oracle, JSON.parse(bytes), `${size}.${threads}`);
    assert.ok(bytes.equals(output), 'native and Wasm bytes differ');
  }
  console.log(size, 'passed', input.length, 'bytes in', n, 'bytes out');
}
