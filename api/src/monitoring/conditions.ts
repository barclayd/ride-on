import type { Snapshot } from '../tracking/model.ts';
import { alertConditions as conditions } from '../worker/wasm.ts';

export const RAIN_WARNING_PROBABILITY = 0.5;

export const alertConditions = (
  snapshot: Snapshot,
): {
  rain: { probability: number; at: string } | null;
  rainLikely: boolean | null;
  cold: { minimumC: number; limitC: number } | null;
  feelsCold: boolean | null;
} => conditions(snapshot, RAIN_WARNING_PROBABILITY);
