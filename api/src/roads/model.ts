import { getPosition } from 'suncalc';
import { type Coordinate, HOUR, hourFloor } from '../ground/contracts.ts';
import { materialFor } from '../ground/wetness.ts';
import {
  ROAD_HISTORY,
  type RoadHour,
  type RoadWeather,
  TRACK_HISTORY,
} from './weather.ts';

export const ROAD_MODEL = 'road-spray-experimental-v1';
export type Condition = 'dry' | 'damp' | 'wet' | 'unknown';
type Reading = {
  condition: Condition;
  reason?: string;
  rain24hMm?: number;
  completedDryHours?: number;
  drying?: number;
  dew?: boolean;
  range?: { faster: Condition; slower: Condition };
};
const unknown = (reason: string): Reading => ({ condition: 'unknown', reason });

// Provisional drying index. Solar altitude here is in degrees. Cloud limits
// insolation, wind helps in unsaturated air, and night removes the solar term.
// This is neither measured irradiance nor reference evapotranspiration.
export const dryingIndex = (h: RoadHour, point: Coordinate) => {
  const { altitude } = getPosition(
    new Date(Date.parse(h.forecastStart) + HOUR / 2),
    point.latitude,
    point.longitude,
  );
  const sun = Math.max(0, Math.sin((altitude * Math.PI) / 180));
  const warmth = Math.max(0, Math.min(1.5, (h.temperature + 5) / 25));
  return (
    0.3 * sun * (1 - 0.85 * h.cloudCover) +
    0.1 * warmth * (1 - h.humidity) * (1 + Math.min(2, h.windSpeed / 12))
  );
};
const wintry = (h: RoadHour) =>
  h.temperature <= 0 ||
  /Freezing|Snow|Sleet|Flurries|Blizzard|Wintry|Hail/.test(h.conditionCode) ||
  ['snow', 'sleet', 'hail', 'mixed'].includes(h.precipitationType);
const classify = (index: number): Condition =>
  index >= 0.18 ? 'wet' : index >= 0.04 ? 'damp' : 'dry';

type State = {
  paved: Condition;
  granular: Condition;
  soft: Condition;
  rain24hMm: number;
  completedDryHours: number;
  drying: number;
  dew: boolean;
  trackGap: boolean;
  reason?: string;
};

// The fast film is shared. Unsealed surfaces also hold deeper moisture,
// which can outlast the visible film. Never treat a firm track as proof of dry tyres.
export const roadTimeline = (
  point: Coordinate,
  weather: RoadWeather,
  startedAt: number,
  through: number,
  checkedAt: number,
) => {
  const snapshots = new Map<number, State>();
  const base = hourFloor(startedAt);
  let film = 0,
    stored = 0,
    lastFreeze = -Infinity,
    lastMissing = -Infinity,
    rain24hMm = 0,
    completedDryHours = 0;
  let drying = 0;
  for (
    let start = base - TRACK_HISTORY * HOUR;
    start < hourFloor(through);
    start += HOUR
  ) {
    const hour = weather.hours.get(start);
    const end = start + HOUR;
    const frozen = hour && wintry(hour);
    const rain = hour && !frozen ? hour.precipitationAmount : 0;
    completedDryHours =
      !hour || frozen || rain > 0
        ? 0
        : Math.min(ROAD_HISTORY, completedDryHours + 1);
    if (!hour) lastMissing = end;
    if (frozen) lastFreeze = end;
    if (hour) {
      drying = dryingIndex(hour, point);
      // Completed rainfall is added last within each hour. A brief late
      // shower can still wet the road on an otherwise bright day.
      if (start >= base - ROAD_HISTORY * HOUR)
        film = Math.min(0.5, Math.max(0, film * 2 ** (-1 / 3) - drying) + rain);
      stored = Math.min(
        60,
        Math.max(0, stored * 2 ** (-1 / 72) - 0.8 * drying) + rain,
      );
    }
    const old = weather.hours.get(start - 24 * HOUR);
    rain24hMm += rain - (old && !wintry(old) ? old.precipitationAmount : 0);
    if (end < base) continue;
    const atArrival = weather.hours.get(end);
    const dew =
      !!atArrival &&
      atArrival.temperature - atArrival.temperatureDewPoint <= 1 &&
      atArrival.humidity >= 0.93;
    const surface = Math.max(film, dew ? 0.05 : 0);
    snapshots.set(end, {
      paved: classify(surface),
      granular: classify(surface + 0.012 * stored),
      soft: classify(surface + 0.03 * stored),
      rain24hMm: Math.max(0, rain24hMm),
      completedDryHours,
      drying,
      dew,
      trackGap: lastMissing > base - TRACK_HISTORY * HOUR,
      reason:
        weather.expiresAt <= checkedAt ||
        (weather.hours.size > 0 && weather.retrievedAt > checkedAt)
          ? 'stale-weather'
          : !atArrival || lastMissing > base - ROAD_HISTORY * HOUR
            ? (weather.failure ?? 'incomplete-weather')
            : end - lastFreeze < 72 * HOUR || wintry(atArrival)
              ? 'freeze-or-thaw'
              : undefined,
    });
  }
  const read = (surface: string, arrival: number): Reading => {
    const cutoff = hourFloor(arrival);
    const state = snapshots.get(cutoff);
    if (!state) return unknown('outside-coverage');
    if (state.reason) return unknown(state.reason);
    if (surface !== 'paved' && state.trackGap)
      return unknown(weather.failure ?? 'incomplete-history');
    // The interval containing passage could include rain after the rider has
    // passed. Flag overlap, never add its amount or charge for active rain.
    const current = weather.hours.get(cutoff);
    if (current && current.precipitationAmount > 0)
      return unknown('rain-during-arrival-hour');
    const material = materialFor(surface);
    const faster = surface === 'unknown' ? state.paved : state.granular;
    const slower = state.soft;
    const unresolved = material === 'unresolved' && surface !== 'paved';
    const condition =
      surface === 'paved'
        ? state.paved
        : material !== 'unresolved'
          ? state[material]
          : faster === slower
            ? faster
            : 'unknown';
    return {
      condition,
      rain24hMm: state.rain24hMm,
      completedDryHours: state.completedDryHours,
      drying: state.drying,
      dew: state.dew,
      ...(unresolved
        ? {
            range: { faster, slower },
            reason:
              condition === 'unknown'
                ? 'surface-disagreement'
                : 'surface-uncertain',
          }
        : {}),
    };
  };
  return Object.assign(read, {
    rainAt: (start: number) => {
      const hour = weather.hours.get(start);
      return hour && !wintry(hour) ? hour.precipitationAmount : 0;
    },
  });
};

export type RoadTimeline = ReturnType<typeof roadTimeline>;

// Trial only. Saturate at sustained spray over most (80%) of the ride.
// The length term prevents a dirty stretch disappearing in a long ride.
export const trialPenalty = (
  cyclingM: number,
  wetM: number,
  dampM: number,
  longestWetM: number,
) => {
  const exposure = (wetM + 0.25 * dampM) / cyclingM;
  // Preserve proportional costs up to 60%, then reach full cost at 80%.
  const volume = Math.min(1, exposure + Math.max(0, exposure - 0.6));
  return (
    Math.round((8 * volume + 2 * Math.min(1, longestWetM / 3000)) * 100) / 100
  );
};
