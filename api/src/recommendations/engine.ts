import {
  type AppleTemperature,
  appleTemperatureAt,
  temperatureSource,
} from '../climate/apple-temperature.ts';
import { era5Source } from '../climate/era5-sunshine.ts';
import {
  compileSeasonalNormal,
  monthlyClimateAt,
} from '../climate/seasonal.ts';
import {
  sunshineClimateVersion,
  sunshineModelVersion,
  sunshineReferenceAt,
} from '../climate/sunshine.ts';
import { haversineKm } from '../geo.ts';
import { type HistoryAssessment, prepareHistory } from '../rides/overlap.ts';
import type { RoadLookup } from '../roads/assessment.ts';
import type { Route } from '../routes/model.ts';
import { type RouteOutline, routeOutline } from '../routes/outline.ts';
import { skyConditions } from '../weather/conditions.ts';
import type {
  ForecastDescriptor,
  LocationForecastResult,
} from '../weather/contracts.ts';
import {
  weatherDescriptors as descriptors,
  ensembleDescriptors,
} from '../weather/descriptors.ts';
import { summarizePrecipitation } from '../weather/precipitation.ts';
import { taiwanPrecipitationProbability } from '../weather/taiwan.ts';
import {
  type AdaptiveByRoute,
  type AdaptiveEvidence,
  coolingLoss,
  describeAdaptation,
} from './adaptive-temperature.ts';
import { assessClimbing, CLIMBING_SHARE } from './climbing.ts';
import { conditionsSchema } from './conditions.ts';
import { planDepartures } from './daylight.ts';
import { assessDistance, DISTANCE_SHARE } from './distance.ts';
import { forecastDetailsFor } from './forecast-details.ts';
import {
  type RecommendationInput,
  resolveMinimumTemperature,
} from './input.ts';
import {
  createComparisonCache,
  type PreparedWeather,
} from './prepared-weather.ts';
import type { PreviousScore } from './score-baselines.ts';
import {
  addTailwindExposure,
  tailwindOpportunity as assessTailwind,
  routeDirectionality,
  tailwindTotals,
} from './tailwind-opportunity.ts';
import type { compileTemperature } from './temperature.ts';
import {
  temperatureAlongRideFor,
  usualClimateFor,
} from './temperature-along-ride.ts';

export { sampleAt } from './weather-sampling.ts';

import { sunshineComfort } from './sunshine-comfort.ts';
import { heatScoreCeiling, temperatureComfort } from './temperature-comfort.ts';
import { windAssistanceBenefit, windExposure } from './wind-comfort.ts';
import { meanWindFrom } from './wind-direction.ts';
import { windStretchesFor } from './wind-stretches.ts';

export const ALGORITHM_VERSION = 'comfort-v0.24';
// Both baseline stores must rebase when an active climate reference changes.
export const climateVersionsFor = (
  { preferences }: RecommendationInput,
  seasonal: Assessed['temperatureAssessment']['seasonal'],
) =>
  preferences.temperature.seasonalTolerance === 'cooler-winters'
    ? {
        temperature: seasonal.source?.version ?? null,
        coverage: seasonal.coveredDistanceFraction,
        sunshine:
          preferences.weights.sunshine > 0 ? sunshineModelVersion : null,
      }
    : null;

export const requiredWeather = [
  descriptors.airTemperature,
  descriptors.windSpeed,
  descriptors.windDirection,
  descriptors.windGust,
  descriptors.precipitationRate,
  descriptors.precipitationProbability,
];
/** Explicit product presets keep their native occurrence event and statistics. */
export const requiredWeatherFor = (
  input: RecommendationInput,
): readonly ForecastDescriptor[] => {
  const d =
    input.forecast.representation === 'ensemble-summary'
      ? ensembleDescriptors
      : descriptors;
  return [
    d.airTemperature,
    d.windSpeed,
    d.windDirection,
    d.windGust,
    d.precipitationRate,
    input.weather.mode === 'strict' &&
    input.weather.providerId === 'taiwan-weather'
      ? taiwanPrecipitationProbability
      : d.precipitationProbability,
    ...(input.preferences.weights.clearSkies > 0 ? [d.totalCloudCover] : []),
    ...(input.preferences.weights.sunshine > 0 ? [d.skyCondition] : []),
  ];
};
const HOUR = 3_600_000;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const roundTemperature = (value: number) => Math.round(value * 10) / 10;
const round = (value: number) => Math.round(value * 100) / 100;
const iso = (value: number) => new Date(value).toISOString();

type Observation = {
  at: number;
  distanceM: number;
  fromM: number;
  toM: number;
  temperatureC: number;
  temperatureRange: NonNullable<
    ReturnType<ReturnType<typeof compileTemperature>['range']>
  >;
  windSpeedKph: number;
  windFromDegrees: number;
  cloudCoverFraction: number | null;
  skyCondition: number | null;
  precipitationType: number | null;
  sunshine: number | null;
  clearSkies: number | null;
  headwindKph: number;
  crosswindKph: number;
  gustKph: number;
  adverseGustKph: number;
  assistance: number;
  precipitationProbability: number;
  precipitationRateMmH: number;
  precipitationAmountMm: number;
  precipitationAmountBasis: 'hourly-accumulation' | 'rate-estimate';
  temperature: number;
  blendTemperature: number;
  effectiveMinimumC: number;
  normalMaximumC: number | null;
  dryness: number;
  nonWindComfort: number;
};
type Failure = {
  standard: string;
  limit: number;
  actual: number;
  at: string;
  date: string;
  timeZone: string;
  positionKm: number;
  affectedDistanceKm: number;
  sections: { fromKm: number; toKm: number; observedAt: string }[];
};
const skyEntries = Object.entries(skyConditions);
const summarize = (rows: readonly Observation[], sunshineEnabled: boolean) => {
  let distance = 0,
    head = 0,
    tail = 0,
    cross = 0,
    assisted = 0;
  let sumWind = 0,
    sumHead = 0,
    sumTail = 0,
    sumCross = 0;
  let sumCloud = 0,
    maxCloud: number | null = 0;
  let minTemperature = Infinity,
    maxTemperature = -Infinity;
  let maxHead = 0,
    maxCross = 0,
    maxGust = 0,
    maxAdverse = 0;
  let maxProbability = 0,
    maxRate = 0,
    maxAmount = 0;
  let amountBasis:
    | Observation['precipitationAmountBasis']
    | 'mixed'
    | undefined = rows[0]?.precipitationAmountBasis;
  const sky = sunshineEnabled ? new Map<number | null, number>() : null;
  for (const row of rows) {
    const { distanceM: length, headwindKph: h, crosswindKph: c } = row;
    distance += length;
    if (c > Math.abs(h)) cross += length;
    else if (h > 0) head += length;
    else tail += length;
    if (-h >= 3 && -h > c) assisted += length;
    sumWind += row.windSpeedKph * length;
    sumHead += Math.max(0, h) * length;
    sumTail += Math.max(0, -h) * length;
    sumCross += c * length;
    maxHead = Math.max(maxHead, h);
    maxCross = Math.max(maxCross, c);
    maxGust = Math.max(maxGust, row.gustKph);
    maxAdverse = Math.max(maxAdverse, row.adverseGustKph);
    minTemperature = Math.min(
      minTemperature,
      row.temperatureRange.minimum.value,
    );
    maxTemperature = Math.max(
      maxTemperature,
      row.temperatureRange.maximum.value,
    );
    maxProbability = Math.max(maxProbability, row.precipitationProbability);
    maxRate = Math.max(maxRate, row.precipitationRateMmH);
    maxAmount = Math.max(maxAmount, row.precipitationAmountMm);
    if (row.precipitationAmountBasis !== amountBasis) amountBasis = 'mixed';
    if (row.cloudCoverFraction === null) maxCloud = null;
    else if (maxCloud !== null) {
      sumCloud += row.cloudCoverFraction * length;
      maxCloud = Math.max(maxCloud, row.cloudCoverFraction);
    }
    if (sky)
      sky.set(row.skyCondition, (sky.get(row.skyCondition) ?? 0) + length);
  }
  const mean = (total: number) => round(total / distance);
  const skyFractions = sky
    ? Object.fromEntries(
        skyEntries.map(([name, code]) => [name, mean(sky.get(code) ?? 0)]),
      )
    : null;
  return conditionsSchema.parse({
    windDistanceFractions: {
      headwind: mean(head),
      tailwind: mean(tail),
      crosswind: mean(cross),
    },
    precipitationSummary: summarizePrecipitation(rows),
    skyConditionDistanceFractions: sky?.has(null) ? null : skyFractions,
    skyConditionShares: skyFractions
      ? { ...skyFractions, unknown: mean(sky?.get(null) ?? 0) }
      : null,
    windFromDegrees: meanWindFrom(rows),
    averageWindSpeedKph: mean(sumWind),
    averageHeadwindKph: mean(sumHead),
    averageTailwindKph: mean(sumTail),
    averageCrosswindKph: mean(sumCross),
    cloudCoverFraction:
      maxCloud === null
        ? null
        : { mean: mean(sumCloud), maximum: round(maxCloud) },
    distanceKm: round(distance / 1000),
    temperatureC: {
      minimum: roundTemperature(minTemperature),
      maximum: roundTemperature(maxTemperature),
    },
    maximumHeadwindKph: round(maxHead),
    maximumCrosswindKph: round(maxCross),
    maximumGustKph: round(maxGust),
    gustExposure: {
      directionBasis: 'prevailing-wind-estimate',
      maximumAdverseKph: round(maxAdverse),
    },
    maximumPrecipitationProbability: maxProbability,
    maximumPrecipitationRateMmH: round(maxRate),
    maximumPrecipitationAmountMm: roundTemperature(maxAmount),
    precipitationAmountBasis: amountBasis,
    assistedDistanceFraction: mean(assisted),
  });
};

// Resolve once per section and local date, shared by all departures. The two
// datasets have independent coverage, even when temperature carries no weight.
const seasonalForRoute = (
  route: Route,
  preferences: RecommendationInput['preferences'],
  normalForDate: ReturnType<typeof compileSeasonalNormal>,
  apple?: AppleTemperature,
) => {
  if (preferences.temperature.seasonalTolerance === 'none') return null;
  const byLeg = new Map<
    Route['legs'][number],
    {
      normalMaximumC: number | null;
      normalSunshine: number | null;
    }
  >();
  let coveredM = 0;
  let weightedSunshine = 0;
  let gridM = 0;
  let hasUk = false;
  let hasApple = false;
  for (const leg of route.legs) {
    const monthly = monthlyClimateAt(leg.coordinate);
    const other = monthly
      ? undefined
      : appleTemperatureAt(apple, leg.coordinate);
    hasUk ||= !!monthly;
    hasApple ||= !!other;
    const sunshine =
      preferences.weights.sunshine > 0
        ? sunshineReferenceAt(leg.coordinate, normalForDate)
        : null;
    const normalSunshine = sunshine?.fraction ?? null;
    if (sunshine?.grid) gridM += leg.toM - leg.fromM;
    byLeg.set(leg, {
      normalMaximumC: monthly
        ? normalForDate(monthly)
        : (other?.normalMaximumC ?? null),
      normalSunshine,
    });
    if (normalSunshine !== null) {
      coveredM += leg.toM - leg.fromM;
      weightedSunshine += normalSunshine * (leg.toM - leg.fromM);
    }
  }
  return {
    byLeg,
    temperatureSource:
      hasUk || hasApple ? temperatureSource(hasUk, hasApple) : null,
    sunshine: {
      source: !gridM
        ? sunshineClimateVersion
        : gridM === coveredM
          ? era5Source.version
          : sunshineModelVersion,
      ...(gridM > 0 && {
        grid: era5Source,
        gridDistanceFraction: clamp(gridM / route.distanceM),
        stationDistanceFraction: clamp((coveredM - gridM) / route.distanceM),
      }),
      coveredDistanceFraction: clamp(coveredM / route.distanceM),
      normalDaylightFraction: coveredM
        ? round(weightedSunshine / coveredM)
        : null,
    },
  };
};

const skyCodes = new Set<number>(Object.values(skyConditions));

// Geometry and forecast locations do not change between departures. Only
// the arrival time determines whether a distant component is active.
const prepareLegs = (
  route: Route,
  durationMs: number,
  forecasts: ReadonlyMap<string, LocationForecastResult>,
  prepared: ReadonlyMap<string, PreparedWeather>,
  maxLocationDistanceM: number,
  seasonal: ReturnType<typeof seasonalForRoute>,
) =>
  route.legs.map((leg) => {
    const result = forecasts.get(leg.weatherLocationId);
    if (!result || result.status === 'unavailable')
      return {
        issue:
          result?.issues.map((issue) => issue.code).join(', ') ??
          'missing-data',
      };
    if (
      result.issues.some((issue) =>
        [
          'stale-data',
          'insufficient-resolution',
          'outside-coverage',
          'invalid-response',
        ].includes(issue.code),
      )
    )
      return { issue: 'unusable-forecast' };
    const tooFar = (point: typeof leg.coordinate) =>
      haversineKm(
        [leg.coordinate.latitude, leg.coordinate.longitude],
        [point.latitude, point.longitude],
      ) *
        1000 >
      maxLocationDistanceM;
    if (tooFar(result.location.coordinate))
      return { issue: 'forecast-too-far-from-route' };
    const weather = prepared.get(leg.weatherLocationId);
    if (!weather) return { issue: 'missing-weather-at-arrival' };
    return {
      leg,
      weather,
      normals: seasonal?.byLeg.get(leg),
      excluded: weather.components.flatMap((e) =>
        tooFar(e.coordinate) ? e.periods : [],
      ),
      start: (durationMs * leg.fromM) / route.distanceM,
      end: (durationMs * leg.toM) / route.distanceM,
      midpoint: (durationMs * (leg.fromM + leg.toM)) / (2 * route.distanceM),
    };
  });

const assessCandidate = (
  route: Route,
  departure: number,
  durationMs: number,
  input: RecommendationInput,
  sections: ReturnType<typeof prepareLegs>,
  floor: ReturnType<typeof resolveMinimumTemperature>,
  climbing: ReturnType<typeof assessClimbing>,
  distance: ReturnType<typeof assessDistance>,
  history: HistoryAssessment,
  seasonalNormals: ReturnType<typeof seasonalForRoute>,
  directionality: number,
  adaptation: AdaptiveEvidence | undefined,
  details: boolean,
  roads?: RoadLookup,
) => {
  const rows: Observation[] = [];
  const missing = new Set<string>();
  const preferences = input.preferences;
  const weights = preferences.weights;
  const weightTotal =
    weights.temperature +
    weights.wind +
    weights.dryness +
    weights.clearSkies +
    weights.sunshine;
  const temperatureShare = weights.temperature / weightTotal;
  const standards = preferences.minimumStandards;
  let minimum = Infinity,
    maximum = -Infinity,
    maxGust = -Infinity,
    maxRate = -Infinity,
    maxProbability = -Infinity;
  let nonWindSum = 0,
    worstNonWind = Infinity,
    windSum = 0,
    coldSum = 0,
    adaptationSum = 0,
    assistanceSum = 0;
  const tailwind = tailwindTotals();
  let lastWind:
    | {
        bearing: number;
        speed: number;
        direction: number;
        gust: number;
        head: number;
        cross: number;
        exposure: ReturnType<typeof windExposure>;
      }
    | undefined;
  for (const section of sections) {
    if (section.issue !== undefined) {
      missing.add(section.issue);
      continue;
    }
    const { leg, weather, normals } = section;
    const at = departure + section.midpoint;
    if (section.excluded.some((p) => p.start <= at && at < p.end)) {
      missing.add('forecast-too-far-from-route');
      continue;
    }
    const speedMs = weather.speed(at);
    const direction = weather.direction(at);
    const gustMs = weather.gust(at);
    const precipitationRateMmH = weather.rate(at);
    const precipitationProbability = weather.probability(at);
    const cloudCoverFraction =
      weights.clearSkies > 0 ? weather.cloud(at) : null;
    const sky = weights.sunshine > 0 ? weather.sky(at) : null;
    const skyCondition = sky != null && skyCodes.has(sky) ? sky : null;
    const temperatureC = weather.temperature.at(at);
    const temperatureRange = weather.temperature.range(
      departure + section.start,
      departure + section.end,
    );
    if (
      temperatureC == null ||
      !temperatureRange ||
      speedMs == null ||
      direction == null ||
      gustMs == null ||
      precipitationRateMmH == null ||
      precipitationProbability == null ||
      (weights.clearSkies > 0 && cloudCoverFraction === null)
    ) {
      missing.add('missing-weather-at-arrival');
      continue;
    }
    const gustKph = gustMs * 3.6;
    // Compare the actual sampled values. Period gusts can change while
    // nearest-instant sustained winds remain the same.
    if (
      !lastWind ||
      lastWind.bearing !== leg.bearingDegrees ||
      lastWind.speed !== speedMs ||
      lastWind.direction !== direction ||
      lastWind.gust !== gustKph
    ) {
      const angle = ((direction - leg.bearingDegrees) * Math.PI) / 180;
      const head = speedMs * 3.6 * Math.cos(angle),
        cross = Math.abs(speedMs * 3.6 * Math.sin(angle));
      lastWind = {
        bearing: leg.bearingDegrees,
        speed: speedMs,
        direction,
        gust: gustKph,
        head,
        cross,
        exposure: windExposure(head, cross, gustKph, preferences.wind),
      };
    }
    const { head: headwindKph, cross: crosswindKph, exposure } = lastWind;
    const normalMaximumC = normals?.normalMaximumC ?? null;
    const thermal = temperatureComfort(
      temperatureC,
      preferences.temperature,
      normalMaximumC,
    );
    // A legacy high-sensitivity profile already includes an extra cold loss.
    // Apply only the excess so the two adjustments never stack.
    const adaptationLoss =
      adaptation?.status === 'complete' && normalMaximumC !== null
        ? Math.max(
            0,
            coolingLoss(
              temperatureC,
              adaptation.recentC,
              thermal.effectiveMinimumC,
              preferences.temperature.comfortMaxC,
              temperatureShare,
            ) -
              thermal.extraColdLoss * temperatureShare,
          )
        : 0;
    const temperature = adaptationLoss
      ? clamp(thermal.comfort - adaptationLoss / temperatureShare)
      : thermal.comfort;
    const dryness =
      1 -
      clamp(
        0.8 * precipitationProbability + 0.2 * clamp(precipitationRateMmH / 2),
      );
    const clearSkies =
      cloudCoverFraction === null ? null : 1 - cloudCoverFraction;
    const sunshine = sunshineComfort(
      skyCondition,
      preferences.sunshine.sunnyIntervalsComfort,
      normals?.normalSunshine ?? null,
    );
    const nonWindComfort =
      (weights.temperature * thermal.blendComfort +
        weights.dryness * dryness +
        weights.clearSkies * (clearSkies ?? 0) +
        // Unknown sunshine affects preference scoring neutrally; it is not
        // an observation of clear sky, cloud, sunshine duration or probability.
        weights.sunshine * (sunshine ?? 0.5)) /
      weightTotal;
    const length = leg.toM - leg.fromM;
    minimum = Math.min(minimum, temperatureRange.minimum.value);
    maximum = Math.max(maximum, temperatureRange.maximum.value);
    maxGust = Math.max(maxGust, gustKph);
    maxRate = Math.max(maxRate, precipitationRateMmH);
    maxProbability = Math.max(maxProbability, precipitationProbability);
    nonWindSum += nonWindComfort * length;
    worstNonWind = Math.min(worstNonWind, nonWindComfort);
    windSum += exposure.comfort * length;
    coldSum += thermal.coldPenalty * length;
    adaptationSum += adaptationLoss * length;
    assistanceSum += exposure.assistance * length;
    addTailwindExposure(tailwind, length, headwindKph, exposure.assistance);
    if (!details) continue;
    const amount = weather.display.precipitationAmount(at);
    rows.push({
      at,
      distanceM: leg.toM - leg.fromM,
      fromM: leg.fromM,
      toM: leg.toM,
      temperatureC,
      temperatureRange,
      windSpeedKph: speedMs * 3.6,
      windFromDegrees: direction,
      cloudCoverFraction,
      skyCondition,
      precipitationType: weather.precipitationType(at),
      sunshine,
      clearSkies,
      headwindKph,
      crosswindKph,
      gustKph,
      adverseGustKph: exposure.adverseGustKph,
      assistance: exposure.assistance,
      precipitationProbability,
      precipitationRateMmH,
      precipitationAmountMm: amount ?? precipitationRateMmH,
      precipitationAmountBasis:
        amount == null ? 'rate-estimate' : 'hourly-accumulation',
      temperature,
      blendTemperature: thermal.blendComfort,
      effectiveMinimumC: thermal.effectiveMinimumC,
      normalMaximumC,
      dryness,
      nonWindComfort,
    });
  }
  if (missing.size || !sections.length)
    return { status: 'unknown' as const, reasons: [...missing] };
  const below =
    (floor.valueC !== null && minimum < floor.valueC) ||
    maximum > (standards.maximumTemperatureC ?? Infinity) ||
    maxGust > (standards.maximumGustKph ?? Infinity) ||
    maxRate > (standards.maximumPrecipitationRateMmH ?? Infinity) ||
    maxProbability > (standards.maximumPrecipitationProbability ?? Infinity);
  const standardsStatus = below
    ? 'below'
    : !floor.resolved
      ? 'unknown'
      : Object.keys(standards).length
        ? 'meets'
        : 'not_configured';
  const windShare = weights.wind / weightTotal;
  const adaptationLoss = adaptationSum / route.distanceM;
  const coldLoss =
    temperatureShare * (coldSum / route.distanceM) + adaptationLoss;
  const meanWind = windSum / route.distanceM;
  const blend = (sum: number, worst: number, wind: number, loss: number) =>
    100 *
    (0.75 * (sum / route.distanceM) + 0.25 * worst + windShare * wind - loss);
  const unassistedWeatherScore = blend(
    nonWindSum,
    worstNonWind,
    meanWind,
    coldLoss,
  );
  // A wind comfort weight is not consent to prefer assistance over calm. Gate
  // both the score benefit and its potential-points tie-break on an explicit opt-in.
  const assistancePoints = preferences.wind.preferTailwind
    ? 100 * windShare * windAssistanceBenefit(assistanceSum / route.distanceM)
    : 0;
  const rawWeather = (unassistedWeatherScore + assistancePoints) / 100;
  const weatherScore = 100 * clamp(rawWeather);
  const climbingShare = climbing.status === 'assessed' ? CLIMBING_SHARE : 0;
  const distanceShare = distance.comfort === null ? 0 : DISTANCE_SHARE;
  const weatherShare = 1 - climbingShare - distanceShare;
  // Use unrounded section extrema: even a hot section can warrant a less
  // favourable recommendation. Preferences and non-weather bonuses cannot
  // remove this conservative heat screen.
  const heatCeiling = heatScoreCeiling(maximum);
  const combinedScore = (
    weather: number,
    climbingComfort = climbing.comfort ?? 0,
    distanceComfort = distance.comfort ?? 0,
    idealTemperature = false,
  ) =>
    Math.min(
      idealTemperature ? 100 : heatCeiling,
      weatherShare * weather +
        climbingShare * 100 * climbingComfort +
        distanceShare * 100 * distanceComfort,
    );
  const score = combinedScore(weatherScore);
  const departureAt = iso(departure);
  const recentRides = history.assess(route.id, departureAt);
  const afterHistory = (base: number) =>
    Math.max(0, base - recentRides.penaltyPoints);
  const roadPenalty =
    preferences.preferDryRoads && climbing.status !== 'unknown'
      ? (roads?.penalty(route.id, departureAt) ?? null)
      : null;
  const afterDeductions = (base: number) => {
    const live = afterHistory(base);
    return roadPenalty === null ? live : Math.max(0, round(live) - roadPenalty);
  };
  const finalScore = afterDeductions(score);
  const tailwindOpportunity = assessTailwind(
    directionality,
    tailwind,
    preferences.wind,
  );
  if (!details)
    return {
      status: 'ranked' as const,
      departureAt,
      finishAt: iso(departure + durationMs),
      score: round(finalScore),
      weatherScore: round(weatherScore),
      recommendationPriority: round(
        round(finalScore) + tailwindOpportunity.priorityPoints,
      ),
      windAssistance: {
        potentialPoints: round(weatherShare * assistancePoints),
      },
      standards: { status: standardsStatus },
      maximumPrecipitationRateMmH: round(maxRate),
      beforeRoads: round(afterHistory(score)),
    };

  const failures: Failure[] = [];
  // Build section evidence only for standards that actually failed.
  const failure = (
    standard: string,
    limit: number | undefined,
    actual: number,
    value: (row: Observation) => number,
    time: (row: Observation) => number,
    lower = false,
  ) => {
    if (limit === undefined || (lower ? actual >= limit : actual <= limit))
      return;
    let affected = 0,
      worstAt: number | undefined;
    const sections = [];
    for (const row of rows) {
      const v = value(row);
      if (lower ? v >= limit : v <= limit) continue;
      if (worstAt === undefined && v === actual) worstAt = time(row);
      affected += row.distanceM;
      sections.push({
        fromKm: round(row.fromM / 1000),
        toKm: round(row.toM / 1000),
        observedAt: iso(time(row)),
      });
    }
    if (worstAt === undefined) return;
    failures.push({
      standard,
      limit,
      actual,
      at: iso(worstAt),
      date: input.date,
      timeZone: input.timeZone,
      positionKm: round(
        (route.distanceM * (worstAt - departure)) / durationMs / 1000,
      ),
      affectedDistanceKm: round(affected / 1000),
      sections,
    });
  };
  if (below) {
    failure(
      'minimumTemperatureC',
      floor.valueC ?? undefined,
      minimum,
      (r) => r.temperatureRange.minimum.value,
      (r) => r.temperatureRange.minimum.at,
      true,
    );
    failure(
      'maximumTemperatureC',
      standards.maximumTemperatureC,
      maximum,
      (r) => r.temperatureRange.maximum.value,
      (r) => r.temperatureRange.maximum.at,
    );
    failure(
      'maximumGustKph',
      standards.maximumGustKph,
      maxGust,
      (r) => r.gustKph,
      (r) => r.at,
    );
    failure(
      'maximumPrecipitationProbability',
      standards.maximumPrecipitationProbability,
      maxProbability,
      (r) => r.precipitationProbability,
      (r) => r.at,
    );
    failure(
      'maximumPrecipitationRateMmH',
      standards.maximumPrecipitationRateMmH,
      maxRate,
      (r) => r.precipitationRateMmH,
      (r) => r.at,
    );
  }
  const conditions = summarize(rows, weights.sunshine > 0);
  const unknownSunshine = rows.filter((row) => row.sunshine === null);
  const sunshineAssessment =
    weights.sunshine > 0
      ? {
          ...(seasonalNormals && { seasonal: seasonalNormals.sunshine }),
          status: !unknownSunshine.length
            ? ('complete' as const)
            : unknownSunshine.length === rows.length
              ? ('unavailable' as const)
              : ('partial' as const),
          unknownDistanceFraction: clamp(
            unknownSunshine.reduce((sum, row) => sum + row.distanceM, 0) /
              route.distanceM,
          ),
        }
      : null;
  // Midpoints follow route order. Walk each row just once across all hours.
  let nextSection = 0;
  const rideHours = Array.from(
    { length: Math.ceil(durationMs / HOUR) },
    (_, index) => {
      const start = departure + index * HOUR;
      const end = Math.min(start + HOUR, departure + durationMs);
      const first = nextSection;
      while ((rows[nextSection]?.at ?? Infinity) < end) nextSection++;
      const section = rows.slice(first, nextSection);
      return {
        start: iso(start),
        end: iso(end),
        conditions: section.length
          ? summarize(section, weights.sunshine > 0)
          : null,
      };
    },
  );
  const mean = (
    key: 'temperature' | 'temperatureC' | 'dryness' | 'clearSkies' | 'sunshine',
  ) =>
    rows.reduce((sum, row) => sum + (row[key] ?? 0) * row.distanceM, 0) /
    route.distanceM;
  const usefulAssistedShare =
    rows.reduce(
      (sum, row) => sum + (row.assistance > 0 ? row.distanceM : 0),
      0,
    ) / route.distanceM;
  type WeatherFactor = keyof typeof weights;
  const unassistedScore = (ideal: WeatherFactor) => {
    if (ideal === 'wind') return blend(nonWindSum, worstNonWind, 1, coldLoss);
    let sum = 0,
      worst = Infinity;
    const share = weights[ideal] / weightTotal;
    for (const row of rows) {
      const current =
        ideal === 'temperature'
          ? row.blendTemperature
          : (row[ideal] ?? (ideal === 'sunshine' ? 0.5 : 0));
      const adjusted = row.nonWindComfort + share * (1 - current);
      sum += adjusted * row.distanceM;
      worst = Math.min(worst, adjusted);
    }
    return blend(sum, worst, meanWind, ideal === 'temperature' ? 0 : coldLoss);
  };
  // Restore just this deduction before bounding, then reapply all independent
  // adjustments. Report the actual difference between displayed scores.
  const scoreWithoutCooling = adaptationLoss
    ? combinedScore(100 * clamp(rawWeather + adaptationLoss))
    : score;
  const adaptivePoints =
    climbing.status === 'unknown'
      ? null
      : round(afterDeductions(scoreWithoutCooling)) - round(finalScore);
  // Counterfactual gains are not additive allocations. Re-evaluate the same
  // departure with one factor ideal, retaining the ceiling, shares and history.
  const gain = (base: number) =>
    round(Math.max(0, afterDeductions(base) - finalScore));
  const weatherGain = (factor: WeatherFactor) =>
    weights[factor] === 0 && !(factor === 'temperature' && heatCeiling < 100)
      ? null
      : factor === 'sunshine' && unknownSunshine.length
        ? null
        : gain(
            combinedScore(
              100 * clamp((unassistedScore(factor) + assistancePoints) / 100),
              undefined,
              undefined,
              factor === 'temperature',
            ),
          );
  const pointsLost = {
    temperature: weatherGain('temperature'),
    wind: weatherGain('wind'),
    dryness: weatherGain('dryness'),
    clearSkies: weatherGain('clearSkies'),
    sunshine: weatherGain('sunshine'),
    climbing: climbingShare ? gain(combinedScore(weatherScore, 1)) : null,
    distance: distanceShare
      ? gain(combinedScore(weatherScore, undefined, 1))
      : null,
  };
  const scoreWithoutAssistance = combinedScore(
    100 * clamp(unassistedWeatherScore / 100),
  );
  const drawbacks: string[] = [];
  if (sunshineAssessment && sunshineAssessment.status !== 'complete')
    drawbacks.push(
      'Sunshine details are incomplete; unknown sections have a neutral effect on the score.',
    );
  if (recentRides.penaltyPoints > 0)
    drawbacks.push(
      `Recently ridden roads reduce this score by ${round(recentRides.penaltyPoints)} points.`,
    );
  if (recentRides.status === 'unavailable')
    drawbacks.push(
      'Recent ride overlap could not be assessed; no repetition adjustment was applied to this comparison.',
    );
  if (distance.fit?.status === 'below_range')
    drawbacks.push('This ride is shorter than your preferred distance range.');
  if (distance.fit?.status === 'above_range')
    drawbacks.push('This ride is longer than your preferred distance range.');
  if (conditions.cloudCoverFraction && conditions.cloudCoverFraction.mean > 0.5)
    drawbacks.push(
      'Cloud covers more than half the sky on average during this ride.',
    );
  if (minimum < preferences.temperature.comfortMinC)
    drawbacks.push('Some sections are cooler than your comfort range.');
  if (conditions.temperatureC.maximum > preferences.temperature.comfortMaxC)
    drawbacks.push('Some sections are warmer than your comfort range.');
  if (heatCeiling < 100)
    drawbacks.push(
      'High air temperatures limit this score regardless of your preferred range. Humidity, sun, effort and acclimatisation can increase heat strain; this is not a safety assessment.',
    );
  if (conditions.maximumHeadwindKph > preferences.wind.comfortableHeadwindKph)
    drawbacks.push('Some sections have headwinds above your comfort setting.');
  if (conditions.maximumCrosswindKph > preferences.wind.comfortableCrosswindKph)
    drawbacks.push('Some sections have crosswinds above your comfort setting.');
  if (
    rows.some((row) => row.adverseGustKph > preferences.wind.comfortableGustKph)
  )
    drawbacks.push(
      'Estimated opposing or sideways gusts exceed your comfort setting, using the prevailing wind direction.',
    );
  if (
    conditions.maximumPrecipitationProbability > 0 ||
    conditions.maximumPrecipitationRateMmH > 0
  )
    drawbacks.push(
      'Precipitation is possible during this ride; the probability shown is the highest local risk over its native forecast period, not a whole-ride probability.',
    );
  return {
    status: 'assessed' as const,
    previous: null as PreviousScore | null,
    date: input.date,
    departureAt,
    finishAt: iso(departure + durationMs),
    baseScore: round(score),
    score: round(finalScore),
    recommendationPriority: round(
      round(finalScore) + tailwindOpportunity.priorityPoints,
    ),
    tailwindOpportunity,
    recentRides,
    pointsLost,
    weatherScore: round(weatherScore),
    windAssistance: {
      usefulDistanceFraction: round(usefulAssistedShare),
      potentialPoints: round(weatherShare * assistancePoints),
      appliedPoints: round(
        finalScore - afterDeductions(scoreWithoutAssistance),
      ),
    },
    sunshineAssessment,
    temperatureAssessment: {
      ...(adaptation
        ? {
            adaptation: describeAdaptation(
              adaptation,
              mean('temperatureC'),
              adaptivePoints,
              roadPenalty === null
                ? undefined
                : round(afterHistory(scoreWithoutCooling)) -
                    round(afterHistory(score)),
            ),
          }
        : {}),
      coldSensitivity: preferences.temperature.coldSensitivity,
      seasonalTolerance: preferences.temperature.seasonalTolerance,
      idealRangeC: {
        minimum: preferences.temperature.comfortMinC,
        maximum: preferences.temperature.comfortMaxC,
      },
      effectiveMinimumC: {
        minimum: round(Math.min(...rows.map((row) => row.effectiveMinimumC))),
        maximum: round(Math.max(...rows.map((row) => row.effectiveMinimumC))),
      },
      seasonal: {
        status:
          preferences.temperature.seasonalTolerance === 'none'
            ? ('disabled' as const)
            : rows.every((row) => row.normalMaximumC !== null)
              ? ('complete' as const)
              : rows.some((row) => row.normalMaximumC !== null)
                ? ('partial' as const)
                : ('unavailable' as const),
        coveredDistanceFraction: round(
          rows.reduce(
            (sum, row) =>
              sum + (row.normalMaximumC === null ? 0 : row.distanceM),
            0,
          ) / route.distanceM,
        ),
        normalMaximumC: rows.some((row) => row.normalMaximumC !== null)
          ? {
              minimum: round(
                Math.min(
                  ...rows.flatMap((row) =>
                    row.normalMaximumC === null ? [] : [row.normalMaximumC],
                  ),
                ),
              ),
              maximum: round(
                Math.max(
                  ...rows.flatMap((row) =>
                    row.normalMaximumC === null ? [] : [row.normalMaximumC],
                  ),
                ),
              ),
            }
          : null,
        source: seasonalNormals?.temperatureSource ?? null,
      },
    },
    factors: {
      distance:
        distance.comfort === null ? null : round(100 * distance.comfort),
      climbing:
        climbing.comfort === null ? null : round(100 * climbing.comfort),
      sunshine:
        conditions.skyConditionDistanceFractions === null
          ? null
          : round(100 * mean('sunshine')),
      temperature: round(Math.min(100 * mean('temperature'), heatCeiling)),
      wind: round(100 * meanWind),
      dryness: round(100 * mean('dryness')),
      clearSkies:
        conditions.cloudCoverFraction === null
          ? null
          : round(100 * mean('clearSkies')),
    },
    standards: { status: standardsStatus, failures },
    conditions,
    rideHours,
    windStretches: windStretchesFor(
      rows,
      route.distanceM,
      departure,
      durationMs,
    ),
    drawbacks,
  };
};
type Assessed = Extract<
  ReturnType<typeof assessCandidate>,
  { status: 'assessed' }
>;
type Ranked = Extract<ReturnType<typeof assessCandidate>, { status: 'ranked' }>;
type Ordered = Ranked | Assessed;
export const orderDepartures = (a: Ordered, b: Ordered) =>
  Number(b.standards.status === 'meets') -
    Number(a.standards.status === 'meets') ||
  b.recommendationPriority - a.recommendationPriority ||
  b.score - a.score ||
  b.windAssistance.potentialPoints - a.windAssistance.potentialPoints ||
  a.departureAt.localeCompare(b.departureAt);

export const standardsStatusFor = (
  evaluated: readonly {
    departuresUnknown: number;
    departuresStandardsUnknown: number;
    best: { standards: { status: string } } | null;
  }[],
  configured: boolean,
) => {
  const unknown = evaluated.some(
    (r) => r.departuresUnknown > 0 || r.departuresStandardsUnknown > 0,
  );
  const meets = evaluated.some((r) => r.best?.standards.status === 'meets');
  return !configured
    ? 'not_configured'
    : meets
      ? 'match_found'
      : unknown
        ? 'unknown'
        : evaluated.some((r) => r.best)
          ? 'none_meet'
          : 'no_feasible_departure';
};

export const recommendRides = (
  routes: readonly Route[],
  input: RecommendationInput,
  results: readonly LocationForecastResult[],
  nowMs: number,
  maxLocationDistanceM = 10_000,
  // Offline calibration can retain more candidates; the HTTP API keeps three.
  alternativeLimit = 3,
  history: HistoryAssessment = prepareHistory(
    routes,
    input.preferences.recentRides,
    null,
    new Date(nowMs).toISOString(),
    new Date(nowMs).toISOString(),
  ),
  exactDepartures?: ReadonlyMap<string, number>,
  outlines?: ReadonlyMap<string, RouteOutline | null>,
  roads?: RoadLookup,
  temperatureHistory?: AdaptiveByRoute,
  appleTemperature?: AppleTemperature,
  cache = createComparisonCache(),
  plans?: ReadonlyMap<Route, ReturnType<typeof planDepartures>>,
) => {
  const forecasts = new Map(
    results.map((result) => [
      result.status === 'unavailable'
        ? result.requested.id
        : result.location.requested.id,
      result,
    ]),
  );
  const required = requiredWeatherFor(input);
  const prepare = cache.prepare(required);
  const prepared = new Map<string, PreparedWeather>();
  const displayWeather = new Map<string, PreparedWeather['display']>();
  for (const route of routes)
    for (const { weatherLocationId: id } of route.legs) {
      if (prepared.has(id)) continue;
      const result = forecasts.get(id);
      if (!result) continue;
      const weather = prepare(result);
      prepared.set(id, weather);
      displayWeather.set(id, weather.display);
    }
  const floor = resolveMinimumTemperature(input);
  const normalForDate = compileSeasonalNormal(input.date);
  const evaluated = routes.map((route) => {
    const plan =
      plans?.get(route) ??
      planDepartures(route, input, nowMs, exactDepartures?.get(route.id));
    const directionality = routeDirectionality(route);
    const climbing = assessClimbing(
      route,
      input.preferences.climbing.preference,
    );
    const distance = assessDistance(
      route.distanceM,
      input.preferences.distance,
    );
    const seasonalNormals = seasonalForRoute(
      route,
      input.preferences,
      normalForDate,
      appleTemperature,
    );
    const adaptation =
      input.preferences.temperature.seasonalTolerance === 'cooler-winters' &&
      input.preferences.weights.temperature > 0
        ? (temperatureHistory?.[route.id] ?? {
            status: 'unavailable' as const,
            reason: 'missing-history' as const,
          })
        : undefined;
    const usualClimate = usualClimateFor(route, input.date, appleTemperature);
    const sections = prepareLegs(
      route,
      plan.durationMs,
      forecasts,
      prepared,
      maxLocationDistanceM,
      seasonalNormals,
    );
    const assess = (departure: number, details: boolean) =>
      assessCandidate(
        route,
        departure,
        plan.durationMs,
        input,
        sections,
        floor,
        climbing,
        distance,
        history,
        seasonalNormals,
        directionality,
        adaptation,
        details,
        roads,
      );
    const candidates = plan.departures.map((t) => assess(t, false));
    const weatherAssessed = candidates
      .filter((candidate): candidate is Ranked => candidate.status === 'ranked')
      .sort(orderDepartures);
    const assessed = climbing.status === 'unknown' ? [] : weatherAssessed;
    const drierCandidates = roads
      ? assessed
          .filter(
            (c) =>
              (c.standards.status === 'meets' ||
                c.standards.status === 'not_configured') &&
              c.maximumPrecipitationRateMmH < 0.1,
          )
          .map((c) => c.departureAt)
          .sort()
      : [];
    // A second pass over just the selected departures keeps memory bounded
    // by one ride's sections and avoids building unused summaries and charts.
    const withWind = (candidate: Ranked) => {
      const detailed = assess(Date.parse(candidate.departureAt), true);
      if (detailed.status !== 'assessed')
        throw new Error('Ranked departure lost its weather evidence.');
      return {
        ...detailed,
        ...(roads && input.preferences.preferDryRoads
          ? {
              // Road comparisons use the comfort score before the road penalty.
              roadConditions: roads.lookup(
                route.id,
                candidate.departureAt,
                climbing.status === 'unknown' ? null : candidate.beforeRoads,
                drierCandidates,
              ),
            }
          : {}),
        temperatureAlongRide: temperatureAlongRideFor(
          route,
          Date.parse(candidate.departureAt),
          Date.parse(candidate.finishAt),
          displayWeather,
          usualClimate,
          input.timeZone,
          cache.localHour,
        ),
      };
    };
    const best = assessed[0] ? withWind(assessed[0]) : null;
    const partial =
      climbing.status === 'unknown'
        ? [...weatherAssessed].sort(
            (a, b) =>
              b.weatherScore - a.weatherScore ||
              a.departureAt.localeCompare(b.departureAt),
          )[0]
        : undefined;
    const unknown = candidates.filter(
      (candidate) => candidate.status === 'unknown',
    );
    return {
      routeId: route.id,
      routeName: route.name,
      sourceHash: route.sourceHash,
      distanceM: route.distanceM,
      distanceKm: round(route.distanceM / 1000),
      distanceFit: distance.fit,
      ascentM: route.ascentM,
      outline: outlines?.has(route.id)
        ? (outlines.get(route.id) ?? null)
        : routeOutline(route),
      ascentMPerKm:
        climbing.ascentMPerKm === null ? null : round(climbing.ascentMPerKm),
      estimatedDurationMinutes: round(plan.durationMs / 60_000),
      daylight: plan.daylight
        ? { start: iso(plan.daylight.start), end: iso(plan.daylight.end) }
        : null,
      effectiveWindow: plan.effectiveWindow
        ? {
            start: iso(plan.effectiveWindow.start),
            end: iso(plan.effectiveWindow.end),
          }
        : null,
      status: assessed.length
        ? 'assessed'
        : candidates.length
          ? 'unassessable'
          : 'no_feasible_departure',
      departuresTested: candidates.length,
      departuresAssessed: assessed.length,
      departuresUnknown: candidates.length - assessed.length,
      departuresWeatherAssessed: weatherAssessed.length,
      assessedDepartures: assessed.map((c) => ({
        departureAt: c.departureAt,
        finishAt: c.finishAt,
      })),
      partialAssessment: partial
        ? {
            ...withWind(partial),
            status: 'partial' as const,
            score: null,
            recommendationPriority: null,
            tailwindOpportunity: null,
            pointsLost: null,
            reasonCode: 'missing-elevation',
          }
        : null,
      departuresStandardsUnknown: assessed.filter(
        (candidate) => candidate.standards.status === 'unknown',
      ).length,
      best: best
        ? {
            ...best,
            forecastDetails: forecastDetailsFor(
              route,
              best,
              forecasts,
              required,
              cache,
            ),
          }
        : null,
      alternatives: assessed
        .slice(1, 1 + alternativeLimit)
        .map((candidate) => ({
          ...withWind(candidate),
          forecastDetails: forecastDetailsFor(
            route,
            candidate,
            forecasts,
            required,
            cache,
          ),
        })),
      issues: candidates.length
        ? [
            ...new Set([
              ...unknown.flatMap((candidate) => candidate.reasons),
              ...(climbing.status === 'unknown' ? ['missing-elevation'] : []),
            ]),
          ]
        : [
            'No future departure on the configured grid fits the full estimated ride inside daylight and the requested window.',
          ],
      warnings: [
        ...route.warnings,
        ...(climbing.status === 'unknown'
          ? [
              'Your climbing preference cannot be assessed without complete elevation data.',
            ]
          : []),
        ...(unknown.length
          ? [
              'Some departures could not be assessed; the best available result may change when the missing data is available.',
            ]
          : []),
      ],
    };
  });
  const ranked = evaluated
    .filter((route) => route.best !== null)
    .sort((a, b) =>
      a.best && b.best
        ? orderDepartures(a.best, b.best) || a.routeId.localeCompare(b.routeId)
        : 0,
    );
  const minimumStandardsStatus = standardsStatusFor(
    evaluated,
    Object.keys(input.preferences.minimumStandards).length > 0,
  );
  return {
    algorithmVersion: ALGORITHM_VERSION,
    recommendedRouteId: ranked[0]?.routeId ?? null,
    minimumStandardsStatus,
    message:
      minimumStandardsStatus === 'none_meet'
        ? 'No evaluated route and departure meets your minimum standards. The recommendation is the best available, with its drawbacks.'
        : minimumStandardsStatus === 'unknown'
          ? 'No confirmed match for your minimum standards. Some departures or standards could not be assessed.'
          : ranked.length
            ? input.preferences.wind.preferTailwind &&
              input.preferences.wind.prioritiseTailwindOpportunities
              ? 'Routes ranked by comfort and your tailwind opportunity preference.'
              : input.preferences.distance !== null
                ? input.preferences.climbing.preference === 'neutral'
                  ? 'Routes ranked by weather comfort and your preferred distance.'
                  : 'Routes ranked by weather comfort, preferred distance and climbing preference.'
                : input.preferences.climbing.preference === 'neutral'
                  ? 'Routes ranked by comfort throughout the ride.'
                  : 'Routes ranked by weather comfort and your climbing preference.'
            : 'No ride could be recommended for this day.',
    rankings: ranked.map((route, index) => ({ rank: index + 1, ...route })),
    unranked: evaluated.filter((route) => route.best === null),
  };
};
