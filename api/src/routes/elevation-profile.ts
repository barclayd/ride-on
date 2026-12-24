import { z } from 'zod';
import { haversineKm } from '../geo.ts';
import { fetchEvidenceJson } from '../ground/http.ts';
import { sha256 } from '../identity/browser.ts';
import { decodeGeometry, type RideGeometry } from '../rides/geometry.ts';
import type { Coordinate } from '../weather/contracts.ts';

// Open-Meteo accepts at most 100 points a request.
export const ELEVATION_POINTS = 100;
const heights = z
  .array(z.number().min(-500).max(9000))
  .length(ELEVATION_POINTS);
const responseSchema = z.object({ elevation: heights });

export const ELEVATION_ATTRIBUTION = {
  text: 'Elevation by Open-Meteo, using the Copernicus DEM GLO-90; sampled along the route by Ride On.',
  url: 'https://open-meteo.com/en/docs/elevation-api',
  licence: 'CC BY 4.0',
};

/** The ground doesn't move, so entries never expire. `forecastCache` always sets a TTL. */
export type ElevationCache = Readonly<{
  get: (key: string) => Promise<string | null>;
  put: (key: string, value: string) => Promise<void>;
}>;

const between = (a: Coordinate, b: Coordinate, t: number): Coordinate => {
  // The short way round, for a line crossing the date line.
  const east = ((b.longitude - a.longitude + 540) % 360) - 180;
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * t,
    longitude: ((a.longitude + east * t + 540) % 360) - 180,
  };
};

/** Evenly spaced by distance, from the start to the finish. Stored lines drop the points
 * on straight roads, so this measures between them rather than taking the nearest one. */
export const pointsAlong = (
  line: readonly Coordinate[],
  count = ELEVATION_POINTS,
): Coordinate[] => {
  const along = [0];
  line.slice(1).forEach((point, i) => {
    const previous = line[i] as Coordinate;
    along.push(
      (along[i] as number) +
        haversineKm(
          [previous.latitude, previous.longitude],
          [point.latitude, point.longitude],
        ),
    );
  });
  const total = along.at(-1) ?? 0;
  if (total === 0) return [];
  let next = 1;
  return Array.from({ length: count }, (_, step) => {
    const target = (total * step) / (count - 1);
    while (next < line.length - 1 && (along[next] as number) < target) next++;
    const from = along[next - 1] as number;
    const length = (along[next] as number) - from;
    return between(
      line[next - 1] as Coordinate,
      line[next] as Coordinate,
      length ? Math.min(1, (target - from) / length) : 0,
    );
  });
};

const fetchHeights = async (points: readonly Coordinate[]) => {
  const url = new URL('https://api.open-meteo.com/v1/elevation');
  const list = (key: keyof Coordinate) =>
    points.map((point) => point[key].toFixed(5)).join(',');
  url.search = new URLSearchParams({
    latitude: list('latitude'),
    longitude: list('longitude'),
  }).toString();
  return responseSchema.parse(await fetchEvidenceJson(url)).elevation;
};

const readCache = async (cache: ElevationCache, key: string) => {
  try {
    const text = await cache.get(key);
    return text ? (heights.safeParse(JSON.parse(text)).data ?? null) : null;
  } catch {
    return null;
  }
};

/** Null when the line has no length. Throws when Open-Meteo fails, and caches nothing then. */
export const elevationAlong = async (
  geometry: RideGeometry,
  cache: ElevationCache,
): Promise<number[] | null> => {
  const key = `elevation:v1:${await sha256(geometry.data)}`;
  const cached = await readCache(cache, key);
  if (cached) return cached;
  const points = pointsAlong(decodeGeometry(geometry));
  if (!points.length) return null;
  const heightsM = await fetchHeights(points);
  try {
    await cache.put(key, JSON.stringify(heightsM));
  } catch {
    /* The heights are still good if the cache is unavailable. */
  }
  return heightsM;
};
