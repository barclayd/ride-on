import type { Route } from '../routes/model.ts';
import { RideScorer } from '../worker/wasm.ts';
import type { AdaptiveEvidence } from './adaptive-temperature.ts';
import { type assessClimbing, CLIMBING_SHARE } from './climbing.ts';
import { type assessDistance, DISTANCE_SHARE } from './distance.ts';
import type { Preferences, resolveMinimumTemperature } from './input.ts';
import type { PreparedWeather } from './prepared-weather.ts';
import { standardName } from './scoring-ranking.ts';
import { createTemperatureChart } from './temperature-along-ride.ts';

type Section =
  | { issue: string }
  | {
      leg: Route['legs'][number];
      weather: PreparedWeather;
      normals?: {
        normalMaximumC: number | null;
        normalSunshine: number | null;
      };
      excluded: readonly { start: number; end: number }[];
      start: number;
      midpoint: number;
      end: number;
    };

const nullable = (value: number) => (Number.isNaN(value) ? null : value);

// The Wasm interface is numeric throughout. This keeps one boundary crossing
// per forecast site, one for the whole search and one for each selected ride.
// Decode each stream in the same order as RideScorer::evaluate in scoring.rs.
const reader = (values: Float64Array) => {
  let position = 0;
  return () => {
    const value = values[position++];
    if (value === undefined) throw new Error('Truncated scoring result.');
    return value;
  };
};

const observations = (
  sections: readonly Section[],
  departure: number,
  read: () => number,
) =>
  sections.map((section) => {
    if ('issue' in section) throw new Error('Missing scored section.');
    const { leg, weather, normals } = section;
    const at = departure + section.midpoint;
    const temperatureC = read();
    const minimum = { value: read(), at: read() };
    const maximum = { value: read(), at: read() };
    const windSpeedKph = read();
    const windFromDegrees = read();
    const cloudCoverFraction = nullable(read());
    const sky = read();
    const sunshine = nullable(read());
    const headwindKph = read();
    const crosswindKph = read();
    const gustKph = read();
    const adverseGustKph = read();
    const assistance = read();
    const precipitationProbability = read();
    const precipitationRateMmH = read();
    const amount = weather.display.precipitationAmount(at);
    return {
      at,
      distanceM: leg.toM - leg.fromM,
      fromM: leg.fromM,
      toM: leg.toM,
      temperatureC,
      temperatureRange: { minimum, maximum },
      windSpeedKph,
      windFromDegrees,
      cloudCoverFraction,
      skyCondition: sunshine === null ? null : sky,
      precipitationType: weather.precipitationType(at),
      sunshine,
      clearSkies: cloudCoverFraction === null ? null : 1 - cloudCoverFraction,
      headwindKph,
      crosswindKph,
      gustKph,
      adverseGustKph,
      assistance,
      precipitationProbability,
      precipitationRateMmH,
      precipitationAmountMm: amount ?? precipitationRateMmH,
      precipitationAmountBasis:
        amount == null
          ? ('rate-estimate' as const)
          : ('hourly-accumulation' as const),
      temperature: read(),
      effectiveMinimumC: read(),
      normalMaximumC: normals?.normalMaximumC ?? null,
      dryness: read(),
    };
  });
export type Observation = ReturnType<typeof observations>[number];

const decode = (
  read: () => number,
  issues: readonly string[],
  sections: readonly Section[],
  departure?: number,
) => {
  const missing = read();
  if (missing !== 0) {
    const reasons = [];
    for (let i = 0; i < missing; i++) {
      const reason = issues[read()];
      if (reason === undefined) throw new Error('Invalid scoring issue.');
      reasons.push(reason);
    }
    return { status: 'unknown' as const, reasons };
  }
  return {
    status: 'scored' as const,
    minimum: read(),
    maximum: read(),
    maxGust: read(),
    maxRate: read(),
    maxProbability: read(),
    score: read(),
    weatherScore: read(),
    potentialPoints: read(),
    tailwind: { distance: read(), alignment: read(), opposition: read() },
    standardsStatus: standardName(read()),
    details:
      departure === undefined
        ? null
        : {
            meanWind: read(),
            scoreWithoutCooling: read(),
            scoreWithoutAssistance: read(),
            ideal: {
              temperature: read(),
              wind: read(),
              dryness: read(),
              clearSkies: read(),
              sunshine: read(),
              climbing: read(),
              distance: read(),
            },
            rows: observations(sections, departure, read),
          },
  };
};
export type Scored = ReturnType<typeof decode>;

export const withScorer = <T>(
  sections: readonly Section[],
  departures: number[],
  preferences: Preferences,
  floor: ReturnType<typeof resolveMinimumTemperature>,
  route: Route,
  display: ReadonlyMap<string, PreparedWeather['display']>,
  climbing: ReturnType<typeof assessClimbing>,
  distance: ReturnType<typeof assessDistance>,
  adaptation: AdaptiveEvidence | undefined,
  consume: (
    next: () => Scored,
    evidence: (departure: number) => Scored,
    chart: () => ReturnType<typeof createTemperatureChart>,
  ) => T,
): T => {
  const { temperature, wind, sunshine, weights } = preferences;
  const profile = [
    weights.temperature,
    weights.wind,
    weights.dryness,
    weights.clearSkies,
    weights.sunshine,
    temperature.comfortMinC,
    temperature.comfortMaxC,
    Number(temperature.coldSensitivity === 'high'),
    sunshine.sunnyIntervalsComfort,
    adaptation?.status === 'complete' ? adaptation.recentC : NaN,
    wind.comfortableHeadwindKph,
    wind.comfortableCrosswindKph,
    wind.comfortableGustKph,
    wind.crosswindSensitivity,
    Number(wind.preferTailwind),
    route.distanceM,
    climbing.status === 'assessed' ? CLIMBING_SHARE : 0,
    climbing.comfort ?? 0,
    distance.comfort === null ? 0 : DISTANCE_SHARE,
    distance.comfort ?? 0,
    floor.valueC ?? -Infinity,
    preferences.minimumStandards.maximumTemperatureC ?? Infinity,
    preferences.minimumStandards.maximumGustKph ?? Infinity,
    preferences.minimumStandards.maximumPrecipitationRateMmH ?? Infinity,
    preferences.minimumStandards.maximumPrecipitationProbability ?? Infinity,
    Number(floor.resolved),
    Number(Object.keys(preferences.minimumStandards).length > 0),
  ];
  // Negative site IDs record a failed section. Keep issue strings in JS,
  // including provider-specific codes, retaining first-encounter order.
  const issues = [
    '',
    'missing-weather-at-arrival',
    'forecast-too-far-from-route',
  ];
  const sites = new Map<PreparedWeather, number>();
  const geometry: number[] = [];
  for (const section of sections) {
    if ('issue' in section) {
      let id = issues.indexOf(section.issue, 1);
      if (id === -1) id = issues.push(section.issue) - 1;
      geometry.push(-id, 0, 0, 0, 0, 0, 0, 0, 0);
      continue;
    }
    const { weather, leg, start, midpoint, end, normals, excluded } = section;
    let site = sites.get(weather);
    if (site === undefined) {
      site = sites.size;
      sites.set(weather, site);
    }
    geometry.push(
      site,
      start,
      midpoint,
      end,
      leg.toM - leg.fromM,
      leg.bearingDegrees,
      normals?.normalMaximumC ?? NaN,
      normals?.normalSunshine ?? NaN,
      excluded.length,
    );
    for (const period of excluded) geometry.push(period.start, period.end);
  }
  const scorer = new RideScorer(profile, geometry);
  let chart: ReturnType<typeof createTemperatureChart> | undefined;
  try {
    if (departures.length)
      for (const site of sites.keys()) scorer.addSite(site.scoring);
    const read = reader(scorer.rank(departures));
    return consume(
      () => decode(read, issues, sections),
      (departure) =>
        decode(reader(scorer.evidence(departure)), issues, sections, departure),
      () => {
        chart ??= createTemperatureChart(route, display);
        return chart;
      },
    );
  } finally {
    chart?.free();
    scorer.free();
  }
};
