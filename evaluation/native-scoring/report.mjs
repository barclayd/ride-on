import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const samples = readFileSync(process.argv[2] ?? 'target/samples.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
  .filter((r) => r.round >= 0);
const median = (values) => {
  const order = values.slice().sort((a, b) => a - b);
  return (
    (order[Math.floor((order.length - 1) / 2)] +
      order[Math.floor(order.length / 2)]) /
    2
  );
};
const p95 = (values) =>
  values.slice().sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
const show = (x) => Number(x.toFixed(2));
for (const size of ['small', 'large']) {
  const times = (mode) =>
    samples.filter((r) => r.size === size && r.mode === mode);
  const data = [];
  for (const mode of ['ping', 'wasm', 'batch', '1', '2', '4']) {
    const rows = times(mode);
    assert.deepEqual(
      rows.map((r) => r.round),
      Array.from({ length: 36 }, (_, i) => i),
      'Expected one sample per round',
    );
    const ms = rows.map((r) => r.ms);
    const columns = {
      mode,
      n: ms.length,
      p50: show(median(ms)),
      p95: show(p95(ms)),
    };
    if (rows[0].us) {
      for (const [i, name] of ['decode', 'score', 'encode'].entries())
        columns[name] = show(median(rows.map((r) => r.us[i])) / 1000);
      columns.total = show(
        median(rows.map((r) => (r.us[0] + r.us[1] + r.us[2]) / 1000)),
      );
    }
    data.push(columns);
  }
  const differences = times('batch')
    .map(
      (b) =>
        (b.ms - times('wasm').find((r) => r.round === b.round)?.ms) /
        (size === 'small' ? 100 : 10),
    )
    .filter(Number.isFinite);
  console.log(size, 'estimated Wasm ms', show(median(differences)));
  console.table(data);
}
