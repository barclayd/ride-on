import { z } from 'zod';
import { comfortProfile } from '../worker/wasm.ts';
import type { Experience } from './experience.ts';

export const LEARNING_VERSION = 'ride-comfort-shadow-v1';
export const factorNames = ['cold', 'heat', 'wind', 'rain', 'shade'] as const;
export const featuresSchema = z.object({
  cold: z.number().min(0).max(1),
  heat: z.number().min(0).max(1),
  wind: z.number().min(0).max(1),
  rain: z.number().min(0).max(1),
  shade: z.number().min(0).max(1),
});
export type Features = z.infer<typeof featuresSchema>;
export type LearningExample = {
  experience: Experience;
  features: Features;
  quality: number;
  baseline?: number;
};
const clamp = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v));
/** Fixed population prior for the pilot. This is retrospective comfort, not the
 * live forecast scorer: realised rain is never a precipitation probability. */
export const baselineComfort = (x: Features) =>
  clamp(1 - 0.3 * Math.max(x.cold, x.heat) - 0.2 * x.wind - 0.5 * x.rain);

// One compact transfer per ordered history. Field order matches WIDTH and
// comfort_profile in rust/src/rides/learning.rs. Zero denotes a missing rating.
const width = 12;
export function encodeLearning<T>(
  rows: readonly T[],
  read: (row: T) => LearningExample | null,
) {
  const data = new Float64Array(rows.length * width);
  let i = 0;
  for (const row of rows) {
    const example = read(row);
    if (!example) continue;
    const { experience, features, quality, baseline } = example;
    const { feedback, timing } = experience;
    data[i++] = features.cold;
    data[i++] = features.heat;
    data[i++] = features.wind;
    data[i++] = features.rain;
    data[i++] = features.shade;
    data[i++] = baseline ?? baselineComfort(features);
    data[i++] = feedback?.weatherComfort ?? 0;
    data[i++] = quality;
    data[i++] = feedback?.includeInLearning ? 1 : 0;
    data[i++] = timing?.routeFollowed === 'yes' ? 1 : 0;
    data[i++] = timing?.precision === 'approximate' ? 1 : 0;
    data[i++] = feedback?.reasons.some(
      (r) =>
        r.impact === 'negative' &&
        (r.factor === 'tiredness' ||
          r.factor === 'mechanical' ||
          r.factor === 'traffic'),
    )
      ? 1
      : 0;
  }
  return data.subarray(0, i);
}
type Fit = {
  modelVersion: typeof LEARNING_VERSION;
  mode: 'shadow';
  scoringApplied: false;
  eligibleRideCount: number;
  factors: {
    factor: (typeof factorNames)[number];
    evidenceCount: number;
    confidence: number;
    adjustmentPoints: number;
  }[];
  evaluation: {
    kind: 'retrospective-walk-forward';
    prospectiveForecastValidation: false;
    evaluatedRideCount: number;
    baselineMeanAbsoluteError: number | null;
    personalisedMeanAbsoluteError: number | null;
  };
};
const fit = (rows: LearningExample[]): Fit =>
  comfortProfile(
    encodeLearning(rows, (row) => row),
    true,
  );
export const learnComfort = (rows: LearningExample[]) => {
  const { evaluation: _evaluation, ...model } = fit(rows);
  return model;
};
export const evaluateLearning = (rows: LearningExample[]) =>
  fit(rows).evaluation;
export const shadowScore = (
  features: Features,
  profile: ReturnType<typeof learnComfort>,
  baseline = baselineComfort(features),
) => ({
  baseline: baseline * 100,
  personalised: clamp(
    baseline * 100 +
      clamp(
        profile.factors.reduce(
          (sum, f) => sum + features[f.factor] * f.adjustmentPoints,
          0,
        ),
        -10,
        10,
      ),
    0,
    100,
  ),
});
