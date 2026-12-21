import { Temporal } from '@js-temporal/polyfill';
import { seasonalNormal } from '../climate/seasonal.ts';
import { appleWeatherAttribution } from '../weather/apple-attribution.ts';

export const HISTORY_DAYS = 14;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const round = (value: number) => Math.round(value * 100) / 100;

// Product calibration, not a physiological model. The local climate determines
// how quickly a run of cool days replaces the memory of warmer ones.
export const recentTemperature = (
  dailyMeans: readonly number[], // newest complete local day first
  monthly: readonly number[],
  date: string,
) => {
  const today = Temporal.PlainDate.from(date);
  const normal = seasonalNormal(monthly, date);
  const before = seasonalNormal(
    monthly,
    today.subtract({ months: 1 }).toString(),
  );
  const after = seasonalNormal(monthly, today.add({ months: 1 }).toString());
  if (
    normal === null ||
    before === null ||
    after === null ||
    dailyMeans.length !== HISTORY_DAYS ||
    !dailyMeans.every(Number.isFinite)
  )
    return null;
  const trend = after - before;
  const warmth = clamp((normal - 8) / 14);
  const spring = clamp(trend / 8);
  const autumn = clamp(-trend / 8);
  // A cool, cooling season favours the last few days. In summer a
  // fortnight of equally weighted days makes a cold spell slower to accept.
  const memoryDays = Math.min(
    14,
    Math.max(4, 4.5 + 9.5 * warmth + 3 * spring - autumn),
  );
  const weights = dailyMeans.map(
    (_, i) => (1 - i / HISTORY_DAYS) ** (HISTORY_DAYS / memoryDays - 1),
  );
  const recentC =
    dailyMeans.reduce((sum, value, i) => sum + value * (weights[i] ?? 0), 0) /
    weights.reduce((a, b) => a + b, 0);
  return {
    recentC: round(recentC),
    memoryDays: round(memoryDays),
    seasonalTrendC: round(trend),
    normalMaximumC: round(normal),
  };
};

export type TemperatureHistory = {
  status: 'complete';
  fromDate: string;
  throughDate: string;
  retrievedAt: string;
  refreshAt: string;
} & NonNullable<ReturnType<typeof recentTemperature>>;
export type AdaptiveEvidence =
  | TemperatureHistory
  | {
      status: 'unavailable';
      reason:
        | 'missing-climate'
        | 'missing-history'
        | 'provider-unavailable'
        | 'rate-limited'
        | 'budget-exhausted';
    };
export type AdaptiveByRoute = Readonly<Record<string, AdaptiveEvidence>>;

// Return a fraction of the whole weather score, weighted by temperature
// importance. Ignore small drops and cap disappointment in the ideal band.
// Blend continuously into a stronger response below seasonal comfort.
export const coolingLoss = (
  airC: number,
  recentC: number,
  minimumC: number,
  maximumC: number,
  temperatureShare: number,
) => {
  const drop = Math.min(maximumC, recentC) - airC;
  const mild = Math.min(0.03, 0.2 * temperatureShare) * clamp((drop - 3) / 5);
  const cold = Math.min(0.1, 0.65 * temperatureShare) * clamp((drop - 2) / 6);
  const deficit = clamp((minimumC - airC) / 4);
  return mild + (cold - mild) * deficit;
};

export const describeAdaptation = (
  evidence: AdaptiveEvidence,
  meanC: number,
  points: number | null,
  beforeRoads?: number,
) => {
  const source = {
    providerId: 'apple-weather',
    basis: 'historical-forecast',
    attribution: appleWeatherAttribution,
  };
  if (evidence.status === 'unavailable')
    return {
      ...evidence,
      appliedPenaltyPoints: points === null ? null : 0,
      explanation:
        evidence.reason === 'missing-climate'
          ? 'Local seasonal averages are unavailable, so recent temperatures did not adjust this score.'
          : 'Recent temperatures are unavailable, so only the seasonal adjustment was used.',
    };
  const deltaC = round(meanC - evidence.recentC);
  const reason =
    points && points > 0 && deltaC >= -2
      ? 'cooler-sections'
      : deltaC > 2
        ? 'warmer'
        : deltaC < -2
          ? 'cooler'
          : 'similar';
  return {
    ...evidence,
    source,
    deltaC,
    reason,
    appliedPenaltyPoints: points === null ? null : round(points),
    ...(beforeRoads === undefined
      ? {}
      : { penaltyBeforeRoads: round(beforeRoads) }),
    explanation: {
      'cooler-sections':
        'Parts of the ride are cooler than recent daytime temperatures near the route start.',
      cooler: 'Cooler than recent daytime temperatures near the route start.',
      warmer: 'Warmer than recent daytime temperatures near the route start.',
      similar: 'Similar to recent daytime temperatures near the route start.',
    }[reason],
  };
};
