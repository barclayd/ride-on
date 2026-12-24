import { expect, test } from 'bun:test';
import { haversineKm } from '../src/geo.ts';
import { pointsAlong } from '../src/routes/elevation-profile.ts';
import type { Coordinate } from '../src/weather/contracts.ts';

const at = (latitude: number, longitude: number): Coordinate => ({
  latitude,
  longitude,
});
const steps = (points: Coordinate[]) =>
  points.slice(1).map((point, i) => {
    const previous = points[i] as Coordinate;
    return haversineKm(
      [previous.latitude, previous.longitude],
      [point.latitude, point.longitude],
    );
  });

test('100 points run from the start to the finish, evenly spaced across sparse and dense stretches', () => {
  const line = [
    at(50, 0),
    at(50.5, 0),
    at(50.5001, 0),
    at(50.5002, 0),
    at(51, 0),
  ];
  const points = pointsAlong(line);
  expect(points).toHaveLength(100);
  expect(points[0]).toEqual(at(50, 0));
  expect(points.at(-1)?.latitude).toBeCloseTo(51, 9);
  const lengths = steps(points);
  expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(1e-6);
});

test('repeated points and the date line do not bend the spacing', () => {
  const points = pointsAlong(
    [at(0, 179.9), at(0, 179.9), at(0, -179.9), at(0, -179.9)],
    5,
  );
  expect(points.map((p) => Math.abs(p.longitude))).toEqual(
    [179.9, 179.95, 180, 179.95, 179.9].map((v) => expect.closeTo(v, 9)),
  );
});

test('a line with no length has no points', () => {
  expect(pointsAlong([at(50, 0), at(50, 0)])).toEqual([]);
});
