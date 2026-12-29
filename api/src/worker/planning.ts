import type { Dependencies, Session } from '../app.ts';
import {
  assessGround,
  assessmentWindowError,
  MAX_ASSESSMENT_SECTIONS,
} from '../ground/assessment.ts';
import { createGroundCache } from '../ground/cache.ts';
import {
  assessmentRequestSchema,
  requestSchema as groundRequestSchema,
} from '../ground/contracts.ts';
import { openMeteoGroundProvider } from '../ground/open-meteo.ts';
import { collectGroundEvidence } from '../ground/service.ts';
import { ridingSections } from '../ground/spatial.ts';
import { orderDepartures } from '../recommendations/engine.ts';
import {
  defaultSettings,
  type RecommendationInput,
  recommendationApiRequestSchema,
  recommendationWithSettings,
  resolvedRecommendationSchema,
  resolveMinimumTemperature,
} from '../recommendations/input.ts';
import { mergeDays } from '../recommendations/multi-day.ts';
import {
  nextWindowSearches,
  nextWindowsSchema,
} from '../recommendations/next-windows.ts';
import {
  datesBetween,
  resolvePlanningDays,
} from '../recommendations/planning.ts';
import { presentRoute, verdictFor } from '../recommendations/presentation.ts';
import {
  createScoreChangeStore,
  rememberScoreChanges,
} from '../recommendations/score-changes.ts';
import { evaluateComparisons } from '../recommendations/service.ts';
import { recordRecommendation } from '../rides/recommendation-snapshot.ts';
import { prepareRoads } from '../roads/assessment.ts';
import type { Route } from '../routes/model.ts';
import { exactDepartureInput, pinDeparture } from '../tracking/departures.ts';
import { contextFor } from '../tracking/model.ts';
import { issueReferences, withReference } from '../tracking/references.ts';
import { activeTracking } from '../tracking/store.ts';
import { forecastCache } from '../weather/cache.ts';
import { describeWeatherProviders } from '../weather/providers.ts';

export const planningSchemas = {
  assessment: assessmentRequestSchema,
  ground: groundRequestSchema,
  nextWindows: nextWindowsSchema,
  recommendation: recommendationApiRequestSchema,
  resolved: resolvedRecommendationSchema,
};

type Comparison = Awaited<ReturnType<typeof evaluateComparisons>>;

export function planning(
  c: Session,
  dependencies: Dependencies,
  now: () => Date,
) {
  const env = c.env;
  return {
    defaultSettings,
    describeWeatherProviders,
    assessGround,
    assessmentWindowError,
    maxSections: MAX_ASSESSMENT_SECTIONS,
    ridingCount: (route: Route) => ridingSections(route).length,
    groundEvidence: (routes: Route[], issuedAt: Date) =>
      collectGroundEvidence(
        routes,
        createGroundCache(env.ROUTES_DB),
        openMeteoGroundProvider,
        issuedAt,
      ),
    roads: (
      routes: Route[],
      speed: number,
      startedAt: number,
      latestArrival: number,
    ) =>
      prepareRoads(routes, speed, {
        config: env.APPLE_WEATHER_CONFIG_JSON,
        cache: dependencies.cache ?? forecastCache(env),
        db: env.ROUTES_DB,
        signal: c.req.raw.signal,
        now,
        startedAt,
        latestArrival,
      }),
    comparisonContext: (startedAt: Date) => ({
      env,
      ownerId: c.get('ownerId'),
      signal: c.req.raw.signal,
      now,
      startedAt,
      dependencies,
    }),
    nextWindowSearches,
    verdictFor,
    tryWindow: (data: unknown) => resolvedRecommendationSchema.safeParse(data),
    compareWindows: (
      a: Parameters<typeof orderDepartures>[0] & { routeId: string },
      b: Parameters<typeof orderDepartures>[1] & { routeId: string },
    ) => orderDepartures(a, b) || a.routeId.localeCompare(b.routeId),
    activeTracking: dependencies.activeTracking ?? activeTracking,
    resolvePlanningDays,
    datesBetween,
    recommendationWithSettings,
    exactDepartureInput,
    evaluateComparisons,
    mergeDays,
    pinDeparture,
    rememberScoreChanges,
    scoreChangeStore: () =>
      dependencies.scoreChanges ?? createScoreChangeStore(env.ROUTES_DB),
    scoreSources: ({ weather }: Comparison) =>
      weather.routeSources.map(({ routeId, selectedSource, forecast }) => ({
        routeId,
        selectedSource,
        forecast,
      })),
    scoreHistory: ({ history }: Comparison) => ({
      ...history,
      affectedRouteIds: [...history.affectedRouteIds].sort(),
      affectedRideIds: [...history.affectedRideIds].sort(),
    }),
    recordRecommendation:
      dependencies.recordRecommendation ?? recordRecommendation,
    contextFor,
    issueReferences,
    withReference,
    presentRoute,
    resolveMinimumTemperature,
    assumptions,
  };
}
function assumptions(input: RecommendationInput, comparison: Comparison) {
  const recent = input.preferences.recentRides;
  return [
    ...(comparison.weather.routeSources.some(
      (route) => route.selectedSource?.providerId === 'taiwan-weather',
    )
      ? [
          'Taiwan forecasts prefer CWA township temperatures and sustained winds, with bounded interpolation across gaps of at most three hours. CWA rain probabilities retain their three-hour event of at least 0.1 mm. Apple Weather supplies hourly gusts, rainfall and other missing fields or periods; field evidence identifies each source and native interval.',
        ]
      : []),
    ...(recent.mode === 'prefer-variety'
      ? [
          'Recent rides assume the saved route was followed. Shared paths in either direction reduce the combined score by up to 10 points, fading over the configured period. Missing overlap evidence disables this adjustment for the whole comparison.',
        ]
      : []),
    ...(input.preferences.climbing.preference !== 'neutral'
      ? [
          'Climbing preference uses estimated ascent per kilometre, not slope steepness or total effort. It contributes 10% of the score; minimum conditions still take priority. Routes without complete elevation are unranked.',
        ]
      : []),
    ...(input.preferences.distance !== null
      ? [
          'Preferred distance contributes 10% of the score. Every distance inside the inclusive range fits equally; scores decrease gradually outside it without excluding routes. Weather retains 90% of the score, or 80% when climbing is also active. Minimum conditions and whole-ride time windows still take priority.',
        ]
      : []),
    ...(input.preferences.weights.sunshine > 0
      ? [
          ...(input.preferences.temperature.seasonalTolerance ===
          'cooler-winters'
            ? [
                'Seasonal scoring reduces the sunshine penalty by up to half when sunshine is scarce locally at this time of year. Forecasts and minimum conditions stay the same.',
              ]
            : []),
          'Sunshine comfort uses forecast weather symbols: sunny, sunny intervals or other conditions. Category shares describe route sections, not sunshine duration or probability. Unknown symbols remain missing and contribute neutral comfort (0.5) only in the combined score; sunshineAssessment reports the unknown distance fraction. They do not block otherwise usable forecast coverage.',
        ]
      : []),
    ...(comparison.weather.routeSources.some(
      (route) => route.forecast.representation === 'ensemble-summary',
    )
      ? [
          'Weather uses marginal 50th-percentile values and ensemble-mean wind direction, not a joint scenario. Hourly precipitation probability is for more than 0 mm in its native interval.',
        ]
      : []),
    ...(comparison.weather.routeSources.some(
      (route) => route.forecast.freshnessBasis === 'retrieval-time',
    )
      ? [
          'Freshness is measured since retrieval only; the age of the underlying forecast model may be unknown.',
        ]
      : []),
    'Assisted distance requires a tailwind component of at least 3 km/h that exceeds the crosswind component. Calm circular rides do not need tailwinds to score well.',
    'Duration uses constant moving speed; stops, climbing and wind do not yet change the estimate.',
    'The full ride must fit within the common sunrise-to-sunset window across sampled route locations.',
    ...(input.riding.window === 'daylight'
      ? []
      : [
          'The full ride must also fit inside your requested local-time window. Departure slots are anchored at its start.',
        ]),
    'Conditions are evaluated at the midpoint of each route section of up to 500 metres, using weather locations at most 10 km apart.',
    'Temperature is interpolated between adjacent hourly readings; its reported range and personal limits include departure, finish and intervening forecast times. Missing readings are not bridged. Other instant forecasts and short wind means use the nearest hourly validity, up to 30 minutes away. Full-hour means, gusts and precipitation probabilities retain their native period bounds. An hourly precipitation amount is converted to an hourly average rate when supplied by the provider.',
    'Comfort weights are provisional. Weather score combines 75% distance-weighted mean comfort and 25% worst sampled comfort; it is not a probability.',
    'Precipitation includes rain, snow and other forms. The highest local probability over its native forecast period is not the probability of precipitation anywhere on the whole ride.',
  ];
}
