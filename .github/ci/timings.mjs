import { basename } from 'node:path';

// Keep the built-in spec reporter for failures. Print one timing record per
// shard so a full run can refresh timings.json without a network call in CI.
export default async function* timings(events) {
  const elapsed = new Map();
  for await (const { type, data } of events) {
    if (type !== 'test:pass' || !data.file || data.nesting !== 0) continue;
    const name = basename(data.file, '.test.ts');
    elapsed.set(name, (elapsed.get(name) ?? 0) + data.details.duration_ms);
  }
  const seconds = [...elapsed].map(([name, ms]) => [name, Math.max(1, Math.round(ms / 1000))]);
  yield 'Worker timings ' + JSON.stringify(Object.fromEntries(seconds)) + '\n';
}
