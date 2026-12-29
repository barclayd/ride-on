// bun scripts/benchmark-ride-learning.ts /path/to/production/api/src
// Compare the complete shadow fit and walk-forward error on synthetic histories.
// This includes packing for Wasm and excludes storage, Zod and HTTP.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { experienceSchema } from '../src/rides/experience.ts';
import { encodeLearning, type LearningExample } from '../src/rides/learning.ts';
import { comfortProfile } from '../src/worker/wasm.ts';

const src = process.argv[2];
if (!src) throw new Error('Supply the baseline api/src directory.');
const legacy: typeof import('../src/rides/learning.ts') = await import(
  pathToFileURL(resolve(src, 'rides/learning.ts')).href
);
function make(n: number): LearningExample[] {
  return Array.from({ length: n }, (_, i) => ({
    features: {
      cold: (i % 9) / 10,
      heat: (i % 3) / 3,
      wind: ((i * 7) % 11) / 10,
      rain: (i % 12) / 12,
      shade: (i % 7) / 7,
    },
    baseline: i % 3 === 0 ? 0.65 : undefined,
    quality: i % 7 ? 0.75 : 1,
    experience: experienceSchema.parse({
      firstSubmittedAt: '2026-10-01T10:00:00.000Z',
      updatedAt: '2026-10-01T10:00:00.000Z',
      timing: {
        startTime: '09:00',
        durationMinutes: 60,
        startedAt: '2026-10-01T09:00:00.000Z',
        finishedAt: '2026-10-01T10:00:00.000Z',
        precision: i % 5 ? 'confirmed' : 'approximate',
        routeFollowed: 'yes',
      },
      feedback: {
        enjoyment: 4,
        includeInLearning: true,
        weatherComfort: 1 + (i % 5),
        reasons: i % 3 === 0 ? [{ factor: 'traffic', impact: 'negative' }] : [],
      },
    }),
  }));
}
const original = (rows: LearningExample[]) => ({
  ...legacy.learnComfort(rows),
  evaluation: legacy.evaluateLearning(rows),
});
const port = (rows: LearningExample[]): ReturnType<typeof original> =>
  comfortProfile(
    encodeLearning(rows, (r) => r),
    true,
  );
const sizes = [0, 1, 4, 5, 6, 12, 20, 30, 60, 75, 100, 150, 250, 500];
for (const n of sizes) {
  const rows = make(n);
  assert.deepEqual(original(rows), port(rows));
}
const measurements = [10, 100, 500].map((n) => {
  const rows = make(n);
  const reps = n > 100 ? 2 : n > 10 ? 20 : 100;
  const measure = (fn: typeof original) => {
    const t = performance.now();
    for (let i = 0; i < reps; i++) assert.equal(fn(rows).eligibleRideCount, n);
    return (performance.now() - t) / reps;
  };
  for (let r = 0; r < 3; r++) {
    measure(original);
    measure(port);
  }
  const a: number[] = [],
    b: number[] = [];
  for (let r = 0; r < 15; r++) {
    if (r % 2) {
      a.push(measure(original));
      b.push(measure(port));
    } else {
      b.push(measure(port));
      a.push(measure(original));
    }
  }
  const median = (values: number[]) => {
    const value = values.sort((x, y) => x - y)[Math.floor(values.length / 2)];
    assert.ok(value !== undefined);
    return value;
  };
  const baselineMs = median(a),
    rustMs = median(b);
  return { eligibleRows: n, baselineMs, rustMs, speedup: baselineMs / rustMs };
});
console.log(
  JSON.stringify(
    {
      scope: 'Synthetic model only, median of 15 warmed batches in Bun',
      bun: Bun.version,
      equalProfiles: sizes.length,
      measurements,
    },
    null,
    2,
  ),
);
