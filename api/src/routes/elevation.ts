import { filteredAscent as estimate } from '../worker/wasm.ts';

export const filteredAscent = (elevations: readonly number[]): number =>
  estimate(Float64Array.from(elevations));
