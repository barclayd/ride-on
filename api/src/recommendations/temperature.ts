import type { ForecastSample } from '../weather/contracts.ts';
import { temperatureAt, temperatureRange } from '../worker/wasm.ts';

const HOUR = 3_600_000;

/** Temperature observations are instantaneous. An absent value or a period
 * stays a gap. Both the chart and the scorer consume this same column. */
export const compileTemperature = (
  samples: readonly ForecastSample[],
  parse = Date.parse,
) => {
  const origin = samples[0] ? parse(samples[0].validAt) : 0;
  const hourly = samples.every(
    (s, i) => parse(s.validAt) === origin + i * HOUR,
  );
  const column = new Float64Array(3 + samples.length * (hourly ? 1 : 4));
  column[0] = samples.length;
  column[1] = origin;
  column[2] = hourly ? 0 : -1;
  let offset = 3;
  for (const sample of samples) {
    if (!hourly) column[offset++] = parse(sample.validAt);
    column[offset++] =
      sample.time.kind === 'instant' ? (sample.value ?? NaN) : NaN;
    if (!hourly) offset += 2; // No period bounds on instantaneous readings.
  }
  return {
    column,
    at(time: number) {
      const value = temperatureAt(column, time);
      return Number.isNaN(value) ? null : value;
    },
    range(start: number, end: number) {
      const result = temperatureRange(column, start, end);
      if (!result.length) return null;
      return {
        minimum: { at: result[1] ?? NaN, value: result[0] ?? NaN },
        maximum: { at: result[3] ?? NaN, value: result[2] ?? NaN },
      };
    },
  };
};
