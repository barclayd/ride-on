import { haversineKm } from '../geo.ts';
import type { Coordinate } from '../weather/contracts.ts';
import { era5Source, era5SunshineAt } from './era5-sunshine.ts';
import type { compileSeasonalNormal } from './seasonal.ts';
import data from './sunshine.json' with { type: 'json' };

export const sunshineClimateVersion = data.version;
export const sunshineModelVersion = `${data.version}+${era5Source.version}`;

// One degree of latitude exceeds the 100 km search radius. Keep the index
// immutable and use actual distances for the final cutoff, including at ±180°.
const bands = new Map<number, typeof data.stations>();
for (const station of data.stations) {
  const band = Math.floor(station.latitude);
  const entries = bands.get(band) ?? [];
  entries.push(station);
  bands.set(band, entries);
}

/** Fraction of daylight with bright sunshine, never a forecast probability.
 * Blend local stations by inverse distance squared, tapering to zero weight
 * at the boundary so adding a distant station cannot cause a sudden jump. */
export const stationSunshineAt = (
  { latitude, longitude }: Coordinate,
  normalForDate: ReturnType<typeof compileSeasonalNormal>,
) => {
  const band = Math.floor(latitude);
  let total = 0;
  let weight = 0;
  for (let i = band - 1; i <= band + 1; i++) {
    for (const station of bands.get(i) ?? []) {
      if (Math.abs(station.latitude - latitude) > 1) continue;
      const distance = haversineKm(
        [latitude, longitude],
        [station.latitude, station.longitude],
      );
      if (distance >= 100) continue;
      const fraction = normalForDate(station.monthly);
      if (fraction === null) continue;
      // Treat co-located stations equally at the precision of the source.
      const w = (1 / Math.max(distance, 0.1) - 1 / 100) ** 2;
      total += w * fraction;
      weight += w;
    }
  }
  return weight ? total / weight : null;
};

// Keep the station calculation independent of the model, including at the
// outermost edge of the 100 km search. A valid zero still takes priority.
export const sunshineReferenceAt = (
  point: Coordinate,
  normalForDate: ReturnType<typeof compileSeasonalNormal>,
) => {
  const observed = stationSunshineAt(point, normalForDate);
  if (observed !== null) return { fraction: observed, grid: false };
  const estimate = era5SunshineAt(point, normalForDate);
  return estimate === null ? null : { fraction: estimate, grid: true };
};

export const normalSunshineAt = (
  point: Coordinate,
  normalForDate: ReturnType<typeof compileSeasonalNormal>,
) => sunshineReferenceAt(point, normalForDate)?.fraction ?? null;
