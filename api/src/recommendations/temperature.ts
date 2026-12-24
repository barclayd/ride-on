import type { ForecastSample } from '../weather/contracts.ts';
import { compileTimeIndex } from '../weather/forecast-time.ts';

const HOUR = 3_600_000;

/** Only instantaneous temperatures may be interpolated. Never bridge a missing
 * reading, a coarser-than-hourly interval, or the edge of the available forecast. */
export const compileTemperature = (
  samples: readonly ForecastSample[],
  parse = Date.parse,
) => {
  const points = samples.map((sample) => ({
    at: parse(sample.validAt),
    value: sample.time.kind === 'instant' ? sample.value : null,
  }));
  const sampleTimes = points.map((point) => point.at);
  const indexAt = compileTimeIndex(sampleTimes);
  const valueAt = (at: number, index = indexAt(at)): number | null => {
    const right = points[index];
    if (right?.at === at) return right.value;
    const left = points[index - 1];
    if (
      left?.value == null ||
      right?.value == null ||
      right.at - left.at > HOUR ||
      right.at <= left.at
    )
      return null;
    return (
      left.value +
      ((right.value - left.value) * (at - left.at)) / (right.at - left.at)
    );
  };
  const range = (start: number, end: number) => {
    if (!(end >= start)) return null;
    const first = indexAt(start);
    const initial = valueAt(start, first);
    if (initial === null) return null;
    let minimum = { at: start, value: initial },
      maximum = minimum;
    // Extrema occur at the boundaries or interior knots. Consecutive
    // endpoints can both be valid even when a long gap lies between them.
    let previous = start;
    for (let i = first; i <= points.length; i++) {
      const knot = points[i];
      if (knot && knot.at === previous && previous < end) continue;
      const final = !knot || knot.at >= end;
      const at = final ? end : knot.at;
      const value = valueAt(at, i);
      if (value === null || at - previous > HOUR) return null;
      if (value < minimum.value) minimum = { at, value };
      if (value > maximum.value) maximum = { at, value };
      if (final) break;
      previous = at;
    }
    return { minimum, maximum };
  };
  return {
    at: valueAt,
    range,
    indexAt,
    sampleTimes,
  };
};
