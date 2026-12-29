import { groundHistory } from '../worker/wasm.ts';
import { type GroundHour, HOUR } from './contracts.ts';

// The nested windows share a single series ending at the request cutoff.
// Each measurement retains its own coverage and forecast counts.
export const summarizeHistory = (
  hours: readonly GroundHour[],
  endMs: number,
  windows: number[],
) => {
  const count = windows.at(-1) ?? 0;
  const inputs = new Float64Array(count * 4).fill(Number.NaN);
  for (const h of hours) {
    const index = (endMs - Date.parse(h.end)) / HOUR;
    if (index < 0 || index >= count || !Number.isInteger(index)) continue;
    const offset = index * 4;
    inputs[offset] = h.rainMm ?? Number.NaN;
    inputs[offset + 1] = h.precipitationMm ?? Number.NaN;
    inputs[offset + 2] = h.referenceEt0Mm ?? Number.NaN;
    inputs[offset + 3] = Number(h.basis === 'forecast');
  }
  const totals = groundHistory(inputs, windows);
  return windows.map((expectedHours, i) => {
    const measure = (offset: number) => {
      const start = i * 9 + offset;
      const rounded = Math.round((totals[start] as number) * 1000) / 1000;
      const availableHours = totals[start + 1] as number;
      return {
        totalMm: availableHours === expectedHours ? rounded : null,
        knownTotalMm: availableHours ? rounded : null,
        availableHours,
        expectedHours,
        forecastHours: totals[start + 2] as number,
      };
    };
    return {
      start: new Date(endMs - expectedHours * HOUR).toISOString(),
      end: new Date(endMs).toISOString(),
      rain: measure(0),
      precipitation: measure(3),
      referenceEt0: measure(6),
    };
  });
};

export const summarizeHours = (
  hours: readonly GroundHour[],
  endMs: number,
  count: number,
) => {
  const [summary] = summarizeHistory(hours, endMs, [count]);
  if (!summary) throw new RangeError('Missing ground history');
  return summary;
};
