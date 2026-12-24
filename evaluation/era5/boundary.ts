// Compare the actual switch at exposed edges of the WMO search radius.
// These are discontinuity measurements, not independent accuracy estimates.
import { compileSeasonalNormal } from '../../api/src/climate/seasonal.ts';
import data from '../../api/src/climate/sunshine.json';
import { sunshineReferenceAt } from '../../api/src/climate/sunshine.ts';
import { sunshineComfort } from '../../api/src/recommendations/sunshine-comfort.ts';
import { skyConditions } from '../../api/src/weather/conditions.ts';

const degree = Math.PI / 180;
const offset = (
  station: (typeof data.stations)[number],
  bearing: number,
  km: number,
) => {
  const a = station.latitude * degree;
  const d = km / 6371;
  const b = Math.asin(
    Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(bearing),
  );
  const x = Math.atan2(
    Math.sin(bearing) * Math.sin(d) * Math.cos(a),
    Math.cos(d) - Math.sin(a) * Math.sin(b),
  );
  return {
    latitude: b / degree,
    longitude: ((station.longitude + x / degree + 540) % 360) - 180,
  };
};
const relief = (normal: number) =>
  25 * (sunshineComfort(skyConditions.overcast, 0.7, normal) ?? 0);
const dates = Array.from({ length: 12 }, (_, index) =>
  compileSeasonalNormal(`2026-${String(index + 1).padStart(2, '0')}-15`),
);
const previous: number[] = [];
const current: number[] = [];
for (const station of data.stations) {
  for (let i = 0; i < 8; i++) {
    const inside = offset(station, (i * Math.PI) / 4, 99.99);
    const outside = offset(station, (i * Math.PI) / 4, 100.01);
    for (const date of dates) {
      const after = sunshineReferenceAt(outside, date);
      if (!after?.grid) break;
      const before = sunshineReferenceAt(inside, date);
      if (!before || before.grid) throw new Error('Lost a WMO observation');
      const old = relief(before.fraction);
      previous.push(old);
      current.push(Math.abs(old - relief(after.fraction)));
    }
  }
}
const summary = (values: number[]) => {
  values.sort((a, b) => a - b);
  return {
    mean: values.reduce((sum, v) => sum + v, 0) / values.length,
    p90: values[Math.floor(0.9 * values.length)],
    above8: values.filter((v) => v > 8).length / values.length,
  };
};
console.log(
  JSON.stringify({
    edges: current.length / 12,
    previous: summary(previous),
    current: summary(current),
  }),
);
