import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { modes, orders } from './fixture.mjs';

const dir = process.argv[2] ?? 'target';
const cases = [
  'steady-3',
  'steady-12',
  'varied-3',
  'varied-12',
  'varied-dense',
];
const rounds = 30;
function load(file) {
  // All columns are generated identifiers, hex digests or numbers.
  const [header, ...rows] = readFileSync(`${dir}/${file}.csv`, 'utf8')
    .trim()
    .split('\n');
  const fields = header.split(',');
  const data = rows.map((line) => {
    const parts = line.split(',');
    assert.equal(parts.length, fields.length);
    return Object.fromEntries(
      fields.map((field, i) => {
        if (['mode', 'case', 'hash'].includes(field)) return [field, parts[i]];
        const v = Number(parts[i]);
        assert.ok(parts[i].length && Number.isFinite(v) && v >= 0);
        return [field, v];
      }),
    );
  });
  assert.equal(
    data.length,
    cases.length * rounds * (file === 'native' ? 1 : modes.length),
  );
  return data;
}
const http = load(process.argv[3] ?? 'http'),
  cpu = load('cpu'),
  native = load('native');
const sorted = (a) => a.toSorted((a, b) => a - b);
function median(a) {
  const ordered = sorted(a);
  assert.equal(a.length, rounds);
  return (ordered[14] + ordered[15]) / 2;
}
const fmt = (n) => n.toFixed(2);
const p95 = (a) => sorted(a)[Math.ceil(0.95 * a.length) - 1];

function paired(current, variant) {
  const saving = current.map((x, i) => 100 * (1 - variant[i] / x));
  const ordered = sorted(saving);
  return `${fmt(median(saving))}% [${fmt(ordered[9])}, ${fmt(ordered[20])}] (${saving.filter((x) => x > 0).length}/30 faster)`;
}
for (const name of cases) {
  const select = (list) => list.filter((row) => row.case === name);
  const sample = select(http)[0];
  for (const row of [...select(http), ...select(cpu)]) {
    assert.equal(row.departures, sample.departures);
    assert.equal(row.legs, sample.legs);
    assert.equal(
      row.mode,
      modes[orders[(row.round - 1) % orders.length][row.order - 1]],
    );
    if (row.hash) assert.equal(row.hash, sample.hash);
  }
  console.log(
    name,
    sample.departures,
    'departures',
    sample.legs,
    'legs',
    sample.responseBytes,
    'response bytes',
  );
  for (const data of [http, cpu]) {
    const metric = data === http ? 'wall' : 'engine';
    const values = (mode, key) =>
      select(data)
        .filter((row) => row.mode === mode)
        .map((row, i) => {
          assert.equal(row.round, i + 1);
          return row[key];
        });
    for (const mode of modes) {
      const times = values(mode, metric);
      const extras = ['engine', 'search', 'kernel'].map((key) =>
        fmt(median(values(mode, key))),
      );
      console.log(
        metric,
        mode,
        fmt(median(times)),
        'p95',
        fmt(p95(times)),
        'engine/search/kernel',
        extras.join('/'),
      );
    }
    for (const [a, b] of [
      ['current', 'wasm'],
      ['current', 'packed'],
      ['packed', 'wasm'],
    ])
      console.log(
        metric,
        a,
        'to',
        b,
        paired(values(a, metric), values(b, metric)),
      );
    const search = values('current', 'search');
    console.log(
      'first pass share',
      fmt(
        median(values('current', metric).map((t, i) => (100 * search[i]) / t)),
      ),
      '%',
    );
  }
  const times = select(native).map((r, i) => {
    assert.equal(r.round, i + 1);
    return r.ms;
  });
  console.log(
    'native kernel',
    median(times).toFixed(3),
    'p95',
    p95(times).toFixed(3),
  );
}
