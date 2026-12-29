import { getPosition } from 'suncalc';
import { type Coordinate, HOUR, hourFloor } from '../ground/contracts.ts';
import { materialFor } from '../ground/wetness.ts';
import { roadDrying, roadPenalty, roadStates } from '../worker/wasm.ts';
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
const solar = (h: RoadHour, point: Coordinate) => {
  const { altitude } = getPosition(
    new Date(Date.parse(h.forecastStart) + HOUR / 2),
    point.latitude,
    point.longitude,
  );
  return Math.max(0, Math.sin((altitude * Math.PI) / 180));
};
export const dryingIndex = (h: RoadHour, point: Coordinate) =>
  roadDrying(
    solar(h, point),
    h.temperature,
    h.cloudCover,
    h.humidity,
    h.windSpeed,
  );
const wintry = (h: RoadHour) =>
  h.temperature <= 0 ||
  /Freezing|Snow|Sleet|Flurries|Blizzard|Wintry|Hail/.test(h.conditionCode) ||
  ['snow', 'sleet', 'hail', 'mixed'].includes(h.precipitationType);

// Every hour stores five two-bit conditions. The first three are known
// materials, the other two require agreement across plausible materials.
const conditions = ['unknown', 'dry', 'damp', 'wet'] as const;
const decode = (codes: number, shift: number) =>
  conditions[(codes >> shift) & 3] as Condition;
export const surfaceShift = (surface: string) => {
  if (surface === 'paved') return 0;
  if (surface === 'unknown') return 6;
  const material = materialFor(surface);
  return material === 'granular' ? 2 : material === 'soft' ? 4 : 8;
};
const FILM_RETENTION = 2 ** (-1 / 3);
const TRACK_RETENTION = 2 ** (-1 / 72);
const WIDTH = 7;

export const roadTimeline = (
  point: Coordinate,
  weather: RoadWeather,
  startedAt: number,
  through: number,
  checkedAt: number,
) => {
  const base = hourFloor(startedAt);
  const span = Math.max(1, (hourFloor(through) - base) / HOUR + 1);
  // Include the prior 24 hours in case historical weather extends beyond
  // the track window. The Rust model uses them only for rolling rain totals.
  const first = base - (TRACK_HISTORY + 24) * HOUR;
  const data = new Float64Array((TRACK_HISTORY + 24 + span) * 8);
  for (const [at, h] of weather.hours) {
    const i = (at - first) / HOUR;
    if (i < 0 || i >= data.length / 8 || !Number.isInteger(i)) continue;
    const offset = i * 8;
    data[offset] = wintry(h) ? 2 : 1;
    data[offset + 1] = h.precipitationAmount;
    data[offset + 2] = h.temperature;
    data[offset + 3] = h.temperatureDewPoint;
    data[offset + 4] = h.humidity;
    data[offset + 5] = i >= 24 && i < data.length / 8 - 1 ? solar(h, point) : 0;
    data[offset + 6] = h.cloudCover;
    data[offset + 7] = h.windSpeed;
  }
  const stale =
    weather.expiresAt <= checkedAt ||
    (weather.hours.size > 0 && weather.retrievedAt > checkedAt);
  const states = roadStates(
    data,
    TRACK_HISTORY,
    ROAD_HISTORY,
    stale,
    FILM_RETENTION,
    TRACK_RETENTION,
  );
  const codes = new Uint16Array(span);
  for (let i = 0; i < span; i++) codes[i] = states[i * WIDTH] as number;
  const read = (surface: string, arrival: number): Reading => {
    const index = (hourFloor(arrival) - base) / HOUR;
    const code = codes[index];
    if (code === undefined) return unknown('outside-coverage');
    const offset = index * WIDTH;
    const reason = states[offset + 5];
    if (reason === 1) return unknown('stale-weather');
    if (reason === 2) return unknown(weather.failure ?? 'incomplete-weather');
    if (reason === 3) return unknown('freeze-or-thaw');
    if (surface !== 'paved' && states[offset + 6])
      return unknown(weather.failure ?? 'incomplete-history');
    if (reason === 4) return unknown('rain-during-arrival-hour');
    const shift = surfaceShift(surface);
    const condition = decode(code, shift);
    const reading: Reading = {
      condition,
      rain24hMm: states[offset + 1],
      completedDryHours: states[offset + 2],
      drying: states[offset + 3],
      dew: !!states[offset + 4],
    };
    if (shift >= 6) {
      reading.range = {
        faster: decode(code, shift === 6 ? 0 : 2),
        slower: decode(code, 4),
      };
      reading.reason =
        condition === 'unknown' ? 'surface-disagreement' : 'surface-uncertain';
    }
    return reading;
  };
  return Object.assign(read, {
    codes,
    rainAt: (start: number) => {
      const hour = weather.hours.get(start);
      return hour && !wintry(hour) ? hour.precipitationAmount : 0;
    },
  });
};

export type RoadTimeline = ReturnType<typeof roadTimeline>;
export const trialPenalty = roadPenalty;
