import type { ForecastSample } from '../weather/contracts.ts';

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
  const indexAt = (at: number) => {
    let low = 0;
    let high = points.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((points[mid]?.at ?? Infinity) < at) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const valueAt = (at: number): number | null => {
    const index = indexAt(at);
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
    const initial = valueAt(start);
    if (initial === null) return null;
    let minimum = { at: start, value: initial },
      maximum = minimum,
      last = start;
    // Extrema can only occur at the boundaries or at interior knots. An
    // exact endpoint either side of a long gap still needs a midpoint check.
    for (let i = indexAt(start); ; i++) {
      const knot = points[i];
      const at = knot && knot.at < end ? knot.at : end;
      if (at === start && start < end) continue;
      const value = valueAt(at);
      if (value === null || valueAt((last + at) / 2) === null) return null;
      if (value < minimum.value) minimum = { at, value };
      if (value > maximum.value) maximum = { at, value };
      if (at === end) break;
      last = at;
    }
    return { minimum, maximum };
  };
  return {
    at: valueAt,
    range,
    indexAt,
    sampleTimes: points.map((point) => point.at),
  };
};
