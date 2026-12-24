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
