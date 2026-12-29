import { sunshineComfort as evaluate } from '../worker/wasm.ts';

export const sunshineComfort = (
  sky: number | null,
  intervalsComfort: number,
  normal: number | null,
) => {
  const value = evaluate(sky ?? NaN, intervalsComfort, normal ?? NaN);
  return Number.isNaN(value) ? null : value;
};
