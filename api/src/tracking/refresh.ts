import {
  defaultSettings,
  resolvedRecommendationSchema,
} from '../recommendations/input.ts';
import { mergeDays } from '../recommendations/multi-day.ts';
import {
  type ComparisonContext,
  evaluateComparisons,
} from '../recommendations/service.ts';
import { readAlerts } from './alerts.ts';
import { boundedJson, contextFor, digest } from './model.ts';

// Rust passes references to the same route records and forecast context used
// by recommendation requests. Keep large snapshots in the JS heap.
export function refreshServices(
  env: ComparisonContext['env'],
  dependencies: ComparisonContext['dependencies'],
  now: () => Date,
  signal?: AbortSignal,
) {
  return {
    trackingJson: JSON,
    trackingUuid: () => crypto.randomUUID(),
    trackingDigest: digest,
    boundedJson,
    readAlerts,
    trackingDefaults: defaultSettings,
    trackingInput: (value: unknown) =>
      resolvedRecommendationSchema.parse(value),
    trackingContext: contextFor,
    trackingComparisons: (
      ownerId: string,
      startedAt: Date,
      routes: Parameters<typeof evaluateComparisons>[0],
      inputs: Parameters<typeof evaluateComparisons>[1],
      pinned: NonNullable<ComparisonContext['pinned']>,
    ) =>
      evaluateComparisons(routes, inputs, pinned.input, {
        env,
        ownerId,
        startedAt,
        now,
        dependencies,
        pinned,
        signal: signal ?? AbortSignal.timeout(55_000),
      }),
    trackingDays: (
      shared: Parameters<typeof contextFor>[0],
      settings: typeof defaultSettings,
    ) =>
      mergeDays(
        shared.comparisons.map((c) => c.result),
        Object.keys(settings.preferences.minimumStandards).length > 0,
      ),
  };
}
