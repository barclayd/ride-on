/** Provider-neutral display categories, ordered by the v0.15 presentation policy.
 * Numeric codes are stable identifiers; this ordering does not affect scores. */
export const precipitationTypes = {
  drizzle: 1,
  light_showers: 2,
  light_rain: 3,
  showers: 4,
  rain: 5,
  heavy_showers: 6,
  heavy_rain: 7,
  sleet: 8,
  snow: 9,
  hail: 10,
  thunder: 11,
} as const;
export const precipitationSummaries = [
  'dry',
  'possible',
  'drizzle',
  'light_showers',
  'light_rain',
  'showers',
  'rain',
  'heavy_showers',
  'heavy_rain',
  'sleet',
  'snow',
  'hail',
  'thunder',
] as const;
export type PrecipitationSummary = (typeof precipitationSummaries)[number];

const typesByCode = new Map<number, keyof typeof precipitationTypes>(
  (Object.keys(precipitationTypes) as (keyof typeof precipitationTypes)[]).map(
    (name) => [precipitationTypes[name], name],
  ),
);
export const summarizePrecipitation = (
  rows: readonly {
    precipitationType: number | null;
    precipitationRateMmH: number;
    precipitationProbability: number;
  }[],
): PrecipitationSummary => {
  let worst = 0,
    rate = 0,
    probability = 0;
  for (const row of rows) {
    const code = row.precipitationType;
    if (code !== null && code > worst && typesByCode.has(code)) worst = code;
    rate = Math.max(rate, row.precipitationRateMmH);
    probability = Math.max(probability, row.precipitationProbability);
  }
  const kind = typesByCode.get(worst);
  if (kind) return kind;
  if (rate >= 4) return 'heavy_rain';
  if (rate >= 0.5) return 'rain';
  if (rate >= 0.1) return 'light_rain';
  return probability >= 0.3 ? 'possible' : 'dry';
};
