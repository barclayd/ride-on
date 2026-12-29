import { windExposure as evaluate } from '../worker/wasm.ts';
import type { RecommendationInput } from './input.ts';

export { windAssistanceBenefit } from '../worker/wasm.ts';

type WindComfort = Pick<
  RecommendationInput['preferences']['wind'],
  | 'comfortableHeadwindKph'
  | 'comfortableCrosswindKph'
  | 'comfortableGustKph'
  | 'crosswindSensitivity'
>;

export const windExposure = (
  headwindKph: number,
  crosswindKph: number,
  gustKph: number,
  p: WindComfort,
) => {
  const result = evaluate(
    headwindKph,
    crosswindKph,
    gustKph,
    p.comfortableHeadwindKph,
    p.comfortableCrosswindKph,
    p.comfortableGustKph,
    p.crosswindSensitivity,
  );
  return {
    comfort: result[0] ?? NaN,
    adverseGustKph: result[1] ?? NaN,
    assistance: result[2] ?? NaN,
  };
};

export const windComfort = (
  headwindKph: number,
  crosswindKph: number,
  gustKph: number,
  p: WindComfort,
) => windExposure(headwindKph, crosswindKph, gustKph, p).comfort;
