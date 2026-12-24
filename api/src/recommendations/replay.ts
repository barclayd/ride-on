import type { AppleTemperature } from '../climate/apple-temperature.ts';
import type { prepareHistory } from '../rides/overlap.ts';
import type { RoadConditions, RoadLookup } from '../roads/assessment.ts';
import type { Route } from '../routes/model.ts';
import type { LocationForecastResult } from '../weather/contracts.ts';
import type { AdaptiveByRoute } from './adaptive-temperature.ts';
import { planDepartures } from './daylight.ts';
import { recommendRides } from './engine.ts';
import type { RecommendationInput } from './input.ts';

export const createScoreReplay = (
  routes: readonly Route[],
  input: RecommendationInput,
  weather: readonly LocationForecastResult[],
  nowMs: number,
  maxLocationDistanceM: number,
  alternatives: number,
  history: ReturnType<typeof prepareHistory>,
  result: ReturnType<typeof recommendRides>,
  trial?: RoadLookup,
  temperatureHistory?: AdaptiveByRoute,
  appleTemperature?: AppleTemperature,
) => {
  const { assess, ...metadata } = history;
  // Every searched slot can affect the winner. Retain the scalar penalties
  // and just the displayed summaries, never the WeatherKit history.
  const roads: Record<string, RoadConditions> = {};
  for (const route of [...result.rankings, ...result.unranked])
    for (const ride of [
      route.best,
      route.partialAssessment,
      ...route.alternatives,
    ])
      if (ride?.roadConditions)
        roads[route.routeId + ride.departureAt] = ride.roadConditions;
  return {
    routes,
    input,
    weather,
    nowMs,
    maxLocationDistanceM,
    alternatives,
    ...(appleTemperature && { appleTemperature }),
    ...(temperatureHistory
      ? {
          temperatureHistory: Object.fromEntries(
            routes.flatMap(({ id }) =>
              temperatureHistory[id]
                ? [[id, temperatureHistory[id]] as const]
                : [],
            ),
          ),
        }
      : {}),
    ...(Object.keys(roads).length ? { roads } : {}),
    history: {
      ...metadata,
      assessments: routes.flatMap((route) =>
        planDepartures(route, input, nowMs).departures.map((departure) => {
          const departureAt = new Date(departure).toISOString();
          return {
            routeId: route.id,
            departureAt,
            evidence: assess(route.id, departureAt),
            ...(trial && input.preferences.preferDryRoads
              ? { roadPenalty: trial.penalty(route.id, departureAt) }
              : {}),
          };
        }),
      ),
    },
  };
};
export type ScoreReplay = ReturnType<typeof createScoreReplay>;

/** Replay scoring from JSON evidence without provider, database or network access.
 * Recent-ride overlap is an explicit input, not the rider's private history. */
export const replayScore = (replay: ScoreReplay) => {
  const history = new Map(
    replay.history.assessments.map((row) => [
      `${row.routeId}:${row.departureAt}`,
      row,
    ]),
  );
  return recommendRides(
    replay.routes,
    replay.input,
    replay.weather,
    replay.nowMs,
    replay.maxLocationDistanceM,
    replay.alternatives,
    {
      ...replay.history,
      assess: (routeId, departureAt) => {
        const evidence = history.get(`${routeId}:${departureAt}`);
        if (!evidence)
          throw new Error(
            'Replay is missing recent-ride evidence for this departure.',
          );
        return evidence.evidence;
      },
    },
    undefined,
    undefined,
    replay.roads
      ? {
          penalty: (id, at) => history.get(`${id}:${at}`)?.roadPenalty ?? null,
          lookup: (id, at) => {
            const summary = replay.roads?.[id + at];
            if (!summary)
              throw new Error('Replay is missing a road assessment.');
            return summary;
          },
        }
      : undefined,
    replay.temperatureHistory,
    replay.appleTemperature,
  );
};
