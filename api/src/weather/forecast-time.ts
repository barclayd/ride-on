// The same hour occurs across fields, sites and days. Keep the index local
// to a single request and fall back to parsing for unusually long series.
export const forecastTimeParser = () => {
  const times = new Map<string, number>();
  return (iso: string) => {
    const known = times.get(iso);
    if (known !== undefined) return known;
    const time = Date.parse(iso);
    if (times.size < 4096) times.set(iso, time);
    return time;
  };
};

/** First sample at or after the query. A complete, evenly spaced axis allows
 * direct indexing. Gaps, duplicates and irregular grids use a lower bound. */
export const compileTimeIndex = (times: readonly number[]) => {
  const first = times[0] ?? 0;
  const step = (times[1] ?? first) - first;
  if (step > 0 && times.every((time, i) => time === first + i * step))
    return (at: number) =>
      Math.max(0, Math.min(times.length, Math.ceil((at - first) / step)));
  return (at: number) => {
    let low = 0;
    let high = times.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((times[mid] ?? Infinity) < at) low = mid + 1;
      else high = mid;
    }
    return low;
  };
};
