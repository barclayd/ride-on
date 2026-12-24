import assert from 'node:assert/strict';
import type { mergeDays } from '../../api/src/recommendations/multi-day.ts';
import type {
  DailyResult,
  RouteResult,
} from '../../api/src/recommendations/presentation.ts';

type Ride = NonNullable<RouteResult['best']>;
// Project the engine's public objects to the numeric fields returned by Rust.
const values = (f: Ride['factors'] | Ride['pointsLost']) => [
  f.temperature,
  f.wind,
  f.dryness,
  f.clearSkies,
  f.sunshine,
  f.climbing,
  f.distance,
];
function conditions(c: Ride['conditions'] | null) {
  if (!c) return null;
  assert.ok(
    c.skyConditionDistanceFractions &&
      c.cloudCoverFraction &&
      c.windDistanceFractions &&
      c.precipitationSummary &&
      c.gustExposure,
  );
  assert.ok(['rain', 'dry'].includes(c.precipitationSummary));
  return {
    wind: Object.values(c.windDistanceFractions),
    sky: Object.values(c.skyConditionDistanceFractions),
    direction: c.windFromDegrees,
    averages: [
      c.averageWindSpeedKph,
      c.averageHeadwindKph,
      c.averageTailwindKph,
      c.averageCrosswindKph,
    ],
    cloud: [c.cloudCoverFraction.mean, c.cloudCoverFraction.maximum],
    km: c.distanceKm,
    temperature: [c.temperatureC.minimum, c.temperatureC.maximum],
    maxima: [
      c.maximumHeadwindKph,
      c.maximumCrosswindKph,
      c.maximumGustKph,
      c.gustExposure.maximumAdverseKph,
    ],
    rain: c.precipitationSummary === 'rain',
    probability: c.maximumPrecipitationProbability,
    rate: c.maximumPrecipitationRateMmH,
    assisted: c.assistedDistanceFraction,
  };
}

function score(r: Ride) {
  const w = r.windAssistance,
    t = r.tailwindOpportunity;
  return {
    start: Date.parse(r.departureAt),
    finish: Date.parse(r.finishAt),
    score: r.score,
    weather: r.weatherScore,
    priority: r.recommendationPriority,
    meets: r.standards.status === 'meets',
    factors: values(r.factors),
    lost: values(r.pointsLost),
    assistance: [w.usefulDistanceFraction, w.potentialPoints, w.appliedPoints],
    opportunity: [
      t.routeDirectionality,
      t.alignment,
      t.opposingExposure,
      t.priorityPoints,
    ],
  };
}
function ride(r: Ride) {
  assert.ok(r.temperatureAlongRide.usual);
  return {
    summary: {
      conditions: conditions(r.conditions),
      hours: r.rideHours.map((h) => conditions(h.conditions)),
      failures: r.standards.failures.flatMap((f) =>
        f.sections.map((s) => [s.fromKm, s.toKm, Date.parse(s.observedAt)]),
      ),
    },
    stretches: r.windStretches.map((s) => [
      s.fromM,
      s.toM,
      Date.parse(s.startAt),
      Date.parse(s.endAt),
      ['headwind', 'tailwind', 'crosswind', 'light'].indexOf(s.effect),
      s.windFromDegrees,
      s.averageWindSpeedKph,
      s.maximumAdverseGustKph,
    ]),
    forecast: r.forecastDetails.locations.map((l) => {
      const [period] = l.routePeriods;
      assert.ok(period && l.routePeriods.length === 1);
      return {
        period: [Date.parse(period.start), Date.parse(period.end)],
        temperatures: l.temperatures.map((t) => [Date.parse(t.at), t.celsius]),
        gusts: l.gusts.map((g) => [Date.parse(g.start), g.maximumKph]),
      };
    }),
    chart: {
      points: r.temperatureAlongRide.points,
      difference: r.temperatureAlongRide.usual.differenceC,
    },
  };
}
export function oracle(
  daily: DailyResult[],
  ranked: ReturnType<typeof mergeDays>,
) {
  const slots = (r: RouteResult) => {
    assert.ok(r.best);
    return [r.best, ...r.alternatives];
  };
  return {
    daily: daily.flatMap((d, day) =>
      [...d.rankings]
        .sort((a, b) => a.routeId.localeCompare(b.routeId))
        .map((r) => {
          assert.equal(slots(r).length, r.departuresTested);
          return {
            id: r.routeId,
            day,
            scores: slots(r).map(score),
            rides: slots(r).slice(0, 4).map(ride),
          };
        }),
    ),
    ranking: ranked.rankings.map((r) => [
      r.routeId,
      slots(r)
        .slice(0, 4)
        .map((s) => Date.parse(s.departureAt)),
    ]),
  };
}
