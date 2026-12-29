import { haversineKm } from '../geo.ts';
import type { Route } from '../routes/model.ts';
import type {
  ForecastDescriptor,
  LocationForecastResult,
} from '../weather/contracts.ts';
import { intersectIntervals } from '../weather/coverage.ts';
import { dayAvailability, mergeRouteDays } from '../worker/wasm.ts';
import { planDepartures } from './daylight.ts';
import { ALGORITHM_VERSION, standardsStatusFor } from './engine.ts';
import type { RecommendationInput } from './input.ts';
import { createComparisonCache } from './prepared-weather.ts';
import type { DailyResult, RouteResult } from './presentation.ts';
import { addRankingKey, indexed, rankedRoutes } from './scoring-ranking.ts';

export const mergeDays = (
  daily: readonly DailyResult[],
  configured: boolean,
) => {
  const grouped = new Map<string, RouteResult[]>();
  for (const day of daily)
    for (const route of [...day.rankings, ...day.unranked]) {
      const list = grouped.get(route.routeId) ?? [];
      list.push(route);
      grouped.set(route.routeId, list);
    }
  const evaluated = [...grouped.values()].map((variants) => {
    const days: number[] = [];
    const candidates: NonNullable<RouteResult['best']>[] = [];
    const keys: number[] = [];
    for (const variant of variants) {
      const { best, partialAssessment: partial } = variant;
      days.push(
        best ? Date.parse(best.departureAt) : NaN,
        partial?.weatherScore ?? NaN,
        partial ? Date.parse(partial.departureAt) : NaN,
        Number(variant.status === 'unassessable'),
        variant.departuresTested,
        variant.departuresAssessed,
        variant.departuresUnknown,
        variant.departuresStandardsUnknown,
        variant.departuresWeatherAssessed,
      );
      if (best) candidates.push(best, ...variant.alternatives);
    }
    for (const candidate of candidates) addRankingKey(keys, candidate);
    const selected = mergeRouteDays(days, keys);
    const representative = indexed(variants, selected[0]);
    return {
      ...representative,
      best: selected.length > 6 ? indexed(candidates, selected[6]) : null,
      alternatives: Array.from(selected.subarray(7), (index) =>
        indexed(candidates, index),
      ),
      departuresTested: selected[1] ?? 0,
      departuresAssessed: selected[2] ?? 0,
      departuresUnknown: selected[3] ?? 0,
      departuresStandardsUnknown: selected[4] ?? 0,
      departuresWeatherAssessed: selected[5] ?? 0,
      assessedDepartures: variants.flatMap((r) => r.assessedDepartures),
      issues: [...new Set(variants.flatMap((r) => r.issues))],
      warnings: [...new Set(variants.flatMap((r) => r.warnings))],
    };
  });
  const ranked = rankedRoutes(evaluated);
  const status = standardsStatusFor(evaluated, configured);
  return {
    algorithmVersion: ALGORITHM_VERSION,
    minimumStandardsStatus: status,
    recommendedRouteId: ranked[0]?.routeId ?? null,
    message:
      status === 'none_meet'
        ? 'No evaluated route and departure meets your minimum standards. The recommendation is the best available, with its drawbacks.'
        : status === 'unknown'
          ? 'No confirmed match for your minimum standards. Some departures or standards could not be assessed.'
          : ranked.length
            ? 'Routes ranked across the selected dates, with minimum conditions taking priority.'
            : 'No ride could be recommended for the selected dates.',
    rankings: ranked.map((route, index) => ({ ...route, rank: index + 1 })),
    unranked: evaluated.filter((r) => !r.best),
  };
};

/** Coverage concerns essential evidence throughout each route's effective window,
 * independent of the score, route length and whether climbing is known. */
export const daySummary = (
  routes: readonly Route[],
  input: RecommendationInput,
  result: DailyResult,
  forecasts: readonly LocationForecastResult[],
  required:
    | readonly ForecastDescriptor[]
    | ReadonlyMap<string, readonly ForecastDescriptor[]>,
  nowMs: number,
  maxLocationDistanceM = 10_000,
  cache = createComparisonCache(),
  plans?: ReadonlyMap<Route, ReturnType<typeof planDepartures>>,
) => {
  const byId = new Map(
    forecasts.map((r) => [
      r.status === 'unavailable' ? r.requested.id : r.location.requested.id,
      r,
    ]),
  );
  const evidence = new Map(
    [...byId].map(([id, r]) => {
      const descriptors = 'get' in required ? required.get(id) : required;
      return [id, descriptors ? cache.coverage(r, descriptors) : []] as const;
    }),
  );
  const windows = routes.map((route) => {
    const plan = plans?.get(route) ?? planDepartures(route, input, nowMs);
    let intervals = plan.effectiveWindow ? [plan.effectiveWindow] : [];
    for (const location of route.weatherLocations)
      intervals = intersectIntervals(
        intervals,
        evidence.get(location.id) ?? [],
      );
    if (
      route.legs.some((leg) => {
        const forecast = byId.get(leg.weatherLocationId);
        return (
          !forecast ||
          forecast.status === 'unavailable' ||
          haversineKm(
            [leg.coordinate.latitude, leg.coordinate.longitude],
            [
              forecast.location.coordinate.latitude,
              forecast.location.coordinate.longitude,
            ],
          ) *
            1000 >
            maxLocationDistanceM
        );
      })
    )
      intervals = [];
    return { routeId: route.id, ...plan, intervals };
  });
  const data: number[] = [];
  for (const window of windows) {
    data.push(
      window.daylight?.start ?? Infinity,
      window.daylight?.end ?? -Infinity,
      window.effectiveWindow?.start ?? NaN,
      window.effectiveWindow?.end ?? NaN,
      window.departures.length,
      window.intervals.length,
    );
    for (const { start, end } of window.intervals) data.push(start, end);
  }
  let lastEvidence = -Infinity;
  for (const intervals of evidence.values())
    for (const interval of intervals)
      lastEvidence = Math.max(lastEvidence, interval.end);
  const summary = dayAvailability(
    data,
    forecasts.length > 0,
    forecasts.some((f) => f.status !== 'unavailable'),
    lastEvidence,
  );
  const reason = indexed(
    [
      'available',
      'partial_coverage',
      'no_feasible_departure',
      'no_remaining_window',
      'not_evaluated',
      'provider_unavailable',
      'outside_forecast_horizon',
      'missing_data',
    ] as const,
    summary[0],
  );
  const cutoff = summary[1] ?? NaN;
  const daylightStart = summary[2] ?? NaN;
  const daylightEnd = summary[3] ?? NaN;
  const until = Number.isFinite(cutoff) ? new Date(cutoff).toISOString() : null;
  const best = result.rankings[0]?.best ?? null;
  return {
    date: input.date,
    availability:
      reason === 'available'
        ? 'full'
        : reason === 'partial_coverage'
          ? 'partial'
          : 'none',
    availabilityReason: reason,
    availabilityBasis: 'required_windows_for_feasible_routes',
    until,
    daylight:
      Number.isFinite(daylightStart) &&
      Number.isFinite(daylightEnd) &&
      daylightStart < daylightEnd
        ? {
            sunrise: new Date(daylightStart).toISOString(),
            sunset: new Date(daylightEnd).toISOString(),
          }
        : null,
    temperatureMaxC: best?.conditions.temperatureC.maximum ?? null,
    quality: best?.score ?? null,
    recommendedRouteId: result.recommendedRouteId,
    best,
    minimumStandardsStatus: result.minimumStandardsStatus,
    coverage: windows.map((w) => ({
      routeId: w.routeId,
      intervals: w.intervals.map((i) => ({
        start: new Date(i.start).toISOString(),
        end: new Date(i.end).toISOString(),
      })),
    })),
  };
};
