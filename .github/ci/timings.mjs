import { basename } from 'node:path';

// Node attributes individual tests to the helper that registered them.
// File summaries include setup and identify the actual scheduling unit.
export default async function* timings(events) {
  const seconds = {};
  for await (const { type, data } of events) {
    if (type === 'test:summary' && data.file && data.success) {
      seconds[basename(data.file, '.test.ts')] = Math.max(1, Math.round(data.duration_ms / 1000));
    }
  }
  yield 'Worker timings ' + JSON.stringify(seconds) + '\n';
}
