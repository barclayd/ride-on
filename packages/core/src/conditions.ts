// The words and chips for a forecast: temperature, wind, rain and sky.

import { clock, degrees, METRIC, speed, type Units } from './format';
import { item } from './item';
import type {
  Conditions,
  Departure,
  Failure,
  Levels,
  Preferences,
  SkyShares,
  Standard,
} from './types';

export const conditionsText = (c: Conditions, u: Units = METRIC) => {
  const low = degrees(c.temperatureC.minimum, u);
  const high = degrees(c.temperatureC.maximum, u);
  const winds: [string, number][] = [
    ['tailwind', c.averageTailwindKph],
    ['headwind', c.averageHeadwindKph],
    ['crosswind', c.averageCrosswindKph],
  ];
  const [kind, kph] = winds.reduce((a, b) => (b[1] > a[1] ? b : a));
  const wind =
    c.averageWindSpeedKph < 5 ? 'light wind' : `${kind} ${speed(kph, u)}`;
  return `${low === high ? high : `${low}–${high}`}° · ${wind} · ${rainText(c)}`;
};
export const tempText = (c: Conditions, u: Units = METRIC) =>
  `${degrees(c.temperatureC.maximum, u)}°`;
// ponytail: under 10% reads as dry; the card is a summary, the API keeps the detail.
export const rainText = (c: Conditions) => {
  const rain = Math.round(c.maximumPrecipitationProbability * 100);
  return rain < 10 ? 'dry' : `${rain}% rain`;
};

// Journeys tile chips, always temperature · wind · rain; amber where that condition lowers the score.
export const NAMED_WIND_KPH = 10; // below this, the wind's direction isn't worth naming, whatever the unit
const WET: Record<string, string> = {
  drizzle: 'Drizzle',
  light_showers: 'Light showers',
  showers: 'Showers',
  heavy_showers: 'Heavy showers',
  light_rain: 'Light rain',
  rain: 'Rain',
  heavy_rain: 'Heavy rain',
  sleet: 'Sleet',
  hail: 'Hail',
  snow: 'Snow',
  thunder: 'Thunderstorms',
};
type Wetness = Pick<Conditions, 'maximumPrecipitationProbability'> & {
  precipitationSummary?: string | null;
};
const chanceOfRain = (c: Wetness) =>
  `${Math.round(c.maximumPrecipitationProbability * 100)}% chance of rain`;
// "Light showers", "30% chance of rain", or null for a dry ride.
export const wetText = (c: Wetness) => {
  const dry = Math.round(c.maximumPrecipitationProbability * 100) < 10;
  const summary = c.precipitationSummary ?? (dry ? 'dry' : 'possible');
  return summary === 'dry'
    ? null
    : summary === 'possible'
      ? chanceOfRain(c)
      : (WET[summary] ?? 'Rain');
};
export type Chip = {
  icon:
    | 'temperature'
    | 'wind'
    | 'dry'
    | 'wet'
    | 'sun'
    | 'sunCloud'
    | 'cloud'
    | 'fog';
  text: string;
  label: string;
  warn: boolean; // amber: against what the rider asked for
};
// The API's defaults, for users that predate them (planning-api.md).
export const DEFAULT_LEVELS: Levels = { sunshine: 'nice', rain: 'light-ok' };
export const conditionChips = (
  c: Conditions,
  u: Units = METRIC,
  prefs: Partial<Preferences> = {},
  levels: Levels = DEFAULT_LEVELS,
): Chip[] => {
  const { temperature: comfort, wind: windComfort } = prefs;
  const low = Math.round(c.temperatureC.minimum);
  const high = Math.round(c.temperatureC.maximum);
  const [from, to] = [degrees(low, u), degrees(high, u)];
  const temp = `${from === to ? to : `${from}–${to}`}${u.temperature}`;
  const shown = speed(c.averageWindSpeedKph, u);
  const f = c.windDistanceFractions;
  // Named only when one direction covers most of the route.
  const kind =
    f && c.averageWindSpeedKph >= NAMED_WIND_KPH
      ? (['tailwind', 'crosswind', 'headwind'] as const).find((k) => f[k] > 0.5)
      : undefined;
  const chance = chanceOfRain(c);
  const rain = wetText(c);
  return [
    {
      icon: 'temperature',
      text: temp,
      label: `Temperature ${temp}`,
      warn:
        !!comfort && (low < comfort.comfortMinC || high > comfort.comfortMaxC),
    },
    // The wind pill opens "Wind along the ride", where the gusts are; the pill never shows them.
    {
      icon: 'wind',
      text: kind ? `${shown} ${kind}` : shown,
      label: kind
        ? `${kind.charAt(0).toUpperCase()}${kind.slice(1)} ${shown}`
        : `Wind ${shown}`,
      // The speed shown against the comfort for its direction; a mix includes some headwind.
      // A rider who prefers calm loses points to any named wind, a tailwind too.
      warn:
        (!!windComfort &&
          !windComfort.preferTailwind &&
          c.averageWindSpeedKph >= NAMED_WIND_KPH) ||
        (kind !== 'tailwind' &&
          c.averageWindSpeedKph >
            (kind === 'crosswind'
              ? (windComfort?.comfortableCrosswindKph ?? 20)
              : (windComfort?.comfortableHeadwindKph ?? 15))),
    },
    rain
      ? {
          icon: 'wet',
          text: rain,
          label: rain === chance ? chance : `Rain: ${rain.toLowerCase()}`,
          // A bare chance is held to the rider's rain limit, when they've set one.
          warn:
            levels.rain !== 'dont-mind' &&
            (rain !== chance ||
              c.maximumPrecipitationProbability >
                (prefs.minimumStandards?.maximumPrecipitationProbability ?? 0)),
        }
      : { icon: 'dry', text: 'Dry', label: 'Dry, no rain', warn: false },
  ];
};
// The sky chip (handoff v4, 18a), between temperature and wind. Sun and sunny intervals get the
// timeline; a mostly cloudy or misty sky keeps its one-word chip, amber only when sunshine is Important.
// Null hides it: sunshine isn't weighed, or no symbol is forecast at all.
export type SkyKind = 'sunny' | 'sunnyIntervals' | 'other' | 'unknown';
export type Sky = Chip & {
  partial?: boolean; // part of the ride has no sky data: the dashed chip
  segments?: { kind: SkyKind; share: number }[]; // ride order, neighbours merged, shares of distance
  legend?: { kind: SkyKind; name: string; share: string }[];
};
const SKY_KINDS = ['sunny', 'sunnyIntervals', 'other', 'unknown'] as const;
export const SKY_NAMES: Record<SkyKind, string> = {
  sunny: 'Sunny',
  sunnyIntervals: 'Sunny intervals',
  other: 'Cloud',
  unknown: 'Data unavailable',
};
const GAP: Record<SkyKind, number> = {
  sunny: 0,
  sunnyIntervals: 0,
  other: 0,
  unknown: 1,
};
// Cloud, overcast, mist, showers and night all count as 'other'.
const skyKinds = (c: Conditions | null): Record<SkyKind, number> | null => {
  const f: SkyShares | null | undefined =
    c?.skyConditionShares ?? c?.skyConditionDistanceFractions;
  if (!f) return null;
  const { sunny = 0, sunnyIntervals = 0, unknown = 0, ...rest } = f;
  const other = Object.values(rest).reduce((a, b) => a + b, 0);
  return { sunny, sunnyIntervals, other, unknown };
};
// ponytail: 10% of the forecast distance makes sun a real part of a mix; below it the ride is mostly intervals.
const REAL_PART = 0.1;
export const approx = (x: number) =>
  x < 0.025 ? '<5%' : `~${Math.round(x * 20) * 5}%`;
export const skyChip = (
  b: Departure,
  sunshine: Levels['sunshine'] = 'nice',
): Sky | null => {
  const assessed = b.sunshineAssessment;
  if (!assessed || assessed.status === 'unavailable') return null;
  const hours = (b.rideHours ?? []).flatMap((h) =>
    h.conditions?.distanceKm
      ? [{ km: h.conditions.distanceKm, k: skyKinds(h.conditions) ?? GAP }]
      : [],
  );
  const km = hours.reduce((sum, h) => sum + h.km, 0);
  const all =
    skyKinds(b.conditions) ??
    (km
      ? (Object.fromEntries(
          SKY_KINDS.map((kind) => [
            kind,
            hours.reduce((sum, h) => sum + h.k[kind] * h.km, 0) / km,
          ]),
        ) as Record<SkyKind, number>)
      : null);
  if (!all) return null;
  const { sunny, sunnyIntervals, other, unknown } = all;
  const known = sunny + sunnyIntervals + other;
  if (!known) return null;
  if (sunny + sunnyIntervals < other) {
    const f: SkyShares =
      b.conditions.skyConditionShares ??
      b.conditions.skyConditionDistanceFractions ??
      {};
    const cloud = (f.cloudy ?? 0) + (f.overcast ?? 0);
    const fog = f.obscured ?? 0;
    if (!cloud && !fog) return null;
    const text =
      fog > cloud
        ? 'Fog'
        : (f.overcast ?? 0) >= (f.cloudy ?? 0)
          ? 'Overcast'
          : 'Cloudy';
    return {
      icon: fog > cloud ? 'fog' : 'cloud',
      text,
      label: `Sky: ${fog > cloud ? 'fog or mist' : text.toLowerCase()} on ${Math.round(Math.max(cloud, fog) * 100)}% of the route`,
      warn: sunshine === 'important',
    };
  }
  // A rounded share of 1 isn't enough: every ride hour must be sun alone.
  const pure = [all, ...hours.map((h) => h.k)].every(
    (k) => !k.sunnyIntervals && !k.other,
  );
  const partial =
    assessed.status !== 'complete' ||
    assessed.unknownDistanceFraction > 0 ||
    unknown > 0;
  const text = pure
    ? partial
      ? 'Sunny where forecast'
      : 'Sunny throughout'
    : sunny / known < REAL_PART
      ? 'Sunny intervals'
      : sunnyIntervals >= other
        ? 'Sun and sunny intervals'
        : 'Sun and cloud';
  // The order within an hour isn't known: carry on the last colour, then the rest, the gap last.
  const segments: NonNullable<Sky['segments']> = [];
  for (const h of hours.length ? hours : [{ km: 1, k: all }]) {
    const last = segments.at(-1);
    for (const kind of new Set([last?.kind ?? 'sunny', ...SKY_KINDS])) {
      const share = (h.k[kind] * h.km) / (km || 1);
      if (share <= 0) continue;
      const tail = segments.at(-1);
      if (tail?.kind === kind) tail.share += share;
      else segments.push({ kind, share });
    }
  }
  const present = SKY_KINDS.filter((kind) => all[kind] > 0);
  return {
    icon: pure ? 'sun' : 'sunCloud',
    text,
    label: `Sky: ${text.toLowerCase()}${partial && !pure ? ' where forecast' : ''}`,
    warn: false,
    partial,
    segments,
    legend: present.map((kind) => ({
      kind,
      name: SKY_NAMES[kind],
      share: present.length === 1 ? 'Throughout' : approx(all[kind]),
    })),
  };
};

const FAILURES: Record<
  Standard,
  (f: Failure, timeZone: string, u: Units) => string
> = {
  maximumTemperatureC: (f, _, u) =>
    `Reaches ${degrees(f.actual, u)}° (your limit ${degrees(f.limit, u)}°)`,
  maximumGustKph: (f, _, u) =>
    `Gusts reach ${speed(f.actual, u)} (your limit ${speed(f.limit, u)})`,
  maximumPrecipitationProbability: (f) =>
    `${Math.round(f.actual * 100)}% chance of rain (your limit ${Math.round(f.limit * 100)}%)`,
  // ponytail: the first failing section's time; the API doesn't say when the minimum occurs.
  minimumTemperatureC: (f, timeZone, u) =>
    `${degrees(f.actual, u)}° at ${clock(item(f.sections, 0).observedAt, timeZone)} (your limit ${degrees(f.limit, u)}°)`,
  maximumPrecipitationRateMmH: (f) =>
    `Rain reaches ${f.actual} mm/h (your limit ${f.limit} mm/h)`,
};
export const failureText = (f: Failure, timeZone: string, u: Units) =>
  FAILURES[f.standard](f, timeZone, u);

// Why a day has no forecast: the short label, then the sentence.
export const NO_FORECAST: Record<string, [string, string]> = {
  outside_forecast_horizon: ['Not yet', 'Forecast not available yet'],
  no_feasible_departure: ['No fit', 'No ride fits your window'],
  no_remaining_window: ['Passed', 'Your window has passed'],
  provider_unavailable: ['No data', 'Your forecast provider returned no data'],
};
