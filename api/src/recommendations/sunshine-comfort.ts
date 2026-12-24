import { skyConditions } from '../weather/conditions.ts';

// Calibrated to a grey UK winter (~22% sunny daylight near London) and
// summer (~44%). Discount only the missing comfort, never the saved weight.
export const sunshineComfort = (
  sky: number | null,
  intervalsComfort: number,
  normal: number | null,
) => {
  if (sky === null) return null;
  if (sky === skyConditions.sunny) return 1;
  const base = sky === skyConditions.sunnyIntervals ? intervalsComfort : 0;
  if (normal === null || normal >= 0.4) return base;
  const relief = 0.5 * Math.min(1, (0.4 - normal) / (0.4 - 0.25));
  return base + (1 - base) * relief;
};
