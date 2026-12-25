// What the rider reads figures in. The API and the stored preferences stay metric. As on the iPhone,
// heights follow the distance unit: feet with miles.

import {
  type DistanceUnit,
  METRIC,
  MI,
  regionUnits,
  type Units,
} from '@ride-on/core/format';

export type Show = Units & { distance: DistanceUnit };
export type SavedUnits = {
  display: { unit: DistanceUnit };
  units?: { temperature: 'C' | 'F'; windSpeed: 'kmh' | 'mph' };
};

export const KM: Show = { ...METRIC, distance: 'km' };
const FEET = 3.28084;

/** The account's units. One that never saved °C or km/h reads what its browser's region does. */
export const showOf = (
  saved: SavedUnits | undefined,
  locale: string,
): Show => ({
  ...(saved?.units
    ? {
        temperature: saved.units.temperature === 'F' ? '°F' : '°C',
        wind: saved.units.windSpeed === 'mph' ? 'mph' : 'km/h',
      }
    : regionUnits(locale)),
  distance: saved?.display.unit ?? 'km',
});

export const distanceIn = (metres: number, u: Show) =>
  metres / 1000 / (u.distance === 'mi' ? MI : 1);
export const distance = (metres: number, u: Show) =>
  `${distanceIn(metres, u).toFixed(1)} ${u.distance}`;

export const heightUnit = (u: Show) => (u.distance === 'mi' ? 'ft' : 'm');
export const heightIn = (metres: number, u: Show) =>
  metres * (u.distance === 'mi' ? FEET : 1);
export const height = (metres: number, u: Show) =>
  `${Math.round(heightIn(metres, u))} ${heightUnit(u)}`;
/** ` · 420 m climb`, or nothing for a route without elevation. */
export const climb = (ascentM: number | null, u: Show) =>
  ascentM === null ? '' : ` · ${height(ascentM, u)} climb`;

/** The number `speed` writes, on its own. */
export const speedIn = (kph: number, u: Show) =>
  Math.round(u.wind === 'mph' ? kph / MI : kph);
