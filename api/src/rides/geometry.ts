import { haversineKm } from '../geo.ts';
import type { Coordinate } from '../weather/contracts.ts';
import { decodePolyline, encodePolyline } from '../worker/wasm.ts';

// Six decimal places preserve about 0.1 m precision without retaining GPX metadata.
export { geometrySchema, type RideGeometry } from '../schemas/geometry.ts';

import type { RideGeometry } from '../schemas/geometry.ts';

export const packCoordinates = (points: readonly Coordinate[]) => {
  const data = new Float64Array(points.length * 2);
  let index = 0;
  for (const point of points) {
    data[index++] = point.latitude;
    data[index++] = point.longitude;
  }
  return data;
};
export const encodeGeometry = (
  points: readonly Coordinate[],
): RideGeometry | null => {
  if (points.length < 2 || points.length > 100_000) return null;
  return encodePolyline(packCoordinates(points));
};
export const decodeGeometry = (geometry: RideGeometry): Coordinate[] => {
  const data = decodePolyline(geometry.data, geometry.pointCount);
  const points: Coordinate[] = [];
  for (let i = 0; i < data.length; i += 2) {
    points.push({
      latitude: data[i] as number,
      longitude: data[i + 1] as number,
    });
  }
  return points;
};
export const distanceM = (a: Coordinate, b: Coordinate) =>
  1000 * haversineKm([a.latitude, a.longitude], [b.latitude, b.longitude]);
