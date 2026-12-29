import { thermalComfort } from '../worker/wasm.ts';
import type { Preferences } from './input.ts';

export { heatScoreCeiling } from '../worker/wasm.ts';

export const temperatureComfort = (
  valueC: number,
  preferences: Preferences['temperature'],
  normalMaximumC: number | null,
) => {
  const result = thermalComfort(
    valueC,
    preferences.comfortMinC,
    preferences.comfortMaxC,
    preferences.coldSensitivity === 'high',
    preferences.seasonalTolerance === 'cooler-winters'
      ? (normalMaximumC ?? NaN)
      : NaN,
  );
  return {
    comfort: result[0] ?? NaN,
    blendComfort: result[1] ?? NaN,
    coldPenalty: result[2] ?? NaN,
    extraColdLoss: result[3] ?? NaN,
    effectiveMinimumC: result[4] ?? NaN,
    adjustmentC: result[5] ?? NaN,
  };
};
