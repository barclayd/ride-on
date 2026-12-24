import { expect, test } from 'bun:test';
import type { Rain } from '../src/rain';
import { rainChip, roadHeadline, roadSegments, roadsPanel } from '../src/roads';
import type { RoadCondition, RoadConditions } from '../src/types';

// The design's rides (handoff v12, 1a): [from %, to %, condition] along a route of km.
const roads = (
  km: number,
  segs: [number, number, RoadCondition][],
  more: Partial<RoadConditions> = {},
): RoadConditions => {
  const m = km * 1000;
  const stretches = segs.map(([from, to, condition]) => ({
    fromM: (from / 100) * m,
    toM: (to / 100) * m,
    condition,
  }));
  const distanceM = { dry: 0, damp: 0, wet: 0, unknown: 0 };
  for (const s of stretches) distanceM[s.condition] += s.toM - s.fromM;
  return {
    status: 'estimated',
    cyclingM: m,
    distanceM,
    stretches,
    meanRainLast24hMm: 4.2,
    scoringApplied: true,
    ...more,
  };
};
const LOOP = roads(40, [
  [0, 45, 'dry'],
  [45, 50, 'wet'],
  [50, 100, 'dry'],
]);
const EPPING = roads(48, [
  [0, 30, 'wet'],
  [30, 52, 'damp'],
  [52, 100, 'dry'],
]);
const BRAINTREE = roads(51, [
  [0, 7.8, 'dry'],
  [7.8, 19.6, 'wet'],
  [19.6, 31.4, 'dry'],
  [31.4, 39.2, 'wet'],
  [39.2, 52.9, 'dry'],
  [52.9, 60.8, 'damp'],
  [60.8, 74.5, 'dry'],
  [74.5, 86.3, 'wet'],
  [86.3, 100, 'dry'],
]);
const RICHMOND = roads(35, [
  [0, 86, 'wet'],
  [86, 100, 'dry'],
]);

test('headlines follow the first rule that matches (handoff v12, 1c)', () => {
  expect(roadHeadline(LOOP)).toEqual({
    water: false,
    text: 'Mostly dry roads throughout',
  });
  expect(roadHeadline(EPPING).text).toBe('Surface water for the first 25 km');
  expect(roadHeadline(BRAINTREE).text).toBe(
    'Surface water on about 40% of the route',
  );
  expect(roadHeadline(RICHMOND).text).toBe(
    'Surface water on most of the route',
  );
});

test('a long run is never mostly dry, however small its share', () => {
  const long = roads(100, [
    [0, 50, 'dry'],
    [50, 54, 'wet'],
    [54, 100, 'dry'],
  ]);
  expect(roadHeadline(long)).toEqual({
    water: true,
    text: 'Surface water on about 10% of the route',
  });
});

test('a partial estimate is mostly dry, not throughout', () => {
  const partial = roads(
    40,
    [
      [0, 30, 'unknown'],
      [30, 100, 'dry'],
    ],
    { status: 'partial', scoringApplied: false },
  );
  expect(roadHeadline(partial).text).toBe('Mostly dry roads');
});

test('the first km counts from the first cycling metre', () => {
  const late = roads(48, [
    [0, 10, 'unknown'],
    [10, 52, 'wet'],
    [52, 100, 'dry'],
  ]);
  expect(roadHeadline(late).text).toBe(
    'Surface water on about 40% of the route',
  );
  // A transport leg first: cycling starts 2 km in.
  const offset = roads(48, [
    [4, 52, 'wet'],
    [52, 100, 'dry'],
  ]);
  expect(roadHeadline(offset).text).toBe('Surface water for the first 25 km');
});

test('wet and damp merge into one run; gaps and unknown draw nothing', () => {
  expect(
    roadSegments([
      { fromM: 0, toM: 100, condition: 'wet' },
      { fromM: 100, toM: 300, condition: 'damp' },
      { fromM: 300, toM: 400, condition: 'unknown' },
      { fromM: 400, toM: 500, condition: 'dry' },
      { fromM: 600, toM: 700, condition: 'dry' },
    ]),
  ).toEqual([
    { kind: 'water', fromM: 0, toM: 300 },
    { kind: 'dry', fromM: 400, toM: 500 },
    { kind: 'dry', fromM: 600, toM: 700 },
  ]);
});

test('the panel scales stretches to the whole route', () => {
  const panel = roadsPanel(EPPING, 48_000);
  expect(panel?.headline).toBe('Surface water for the first 25 km');
  expect(panel?.label).toBe(
    'Surface water for the first 25 km, from start to finish',
  );
  expect(panel?.sentence).toBe('After 4 mm of rain in the last day.');
  expect(
    panel?.segments.map((s) => [s.kind, s.left, Math.round(s.width)]),
  ).toEqual([
    ['water', 0, 52],
    ['dry', 52, 48],
  ]);
});

test('the rain sentence needs at least 1 mm', () => {
  expect(
    roadsPanel({ ...LOOP, meanRainLast24hMm: 0.4 }, 40_000)?.sentence,
  ).toBe(null);
  expect(
    roadsPanel({ ...LOOP, meanRainLast24hMm: null }, 40_000)?.sentence,
  ).toBe(null);
});

test('no section without an estimate', () => {
  expect(roadsPanel(undefined, 1000)).toBe(null);
  expect(roadsPanel({ ...LOOP, status: 'unknown' }, 40_000)).toBe(null);
  expect(roadsPanel({ ...LOOP, status: 'not-applicable' }, 40_000)).toBe(null);
});

const RAIN: Rain = {
  text: 'Dry',
  label: 'Dry. Show rain along the ride',
  wet: false,
  dry: true,
  headline: 'Dry ride',
  sentence: '',
  hours: [],
};

test('the chip says surface water only when it lowered the score (version B)', () => {
  expect(rainChip(RAIN, true, EPPING, false)).toEqual({
    text: 'Surface water',
    water: true,
    label: 'Surface water. Show rain and surface water along the ride',
  });
  expect(rainChip(RAIN, true, EPPING, true).label).toBe(
    'Surface water. Hide rain and surface water along the ride',
  );
  // Mostly dry, not scored, rain expected or the preference off: the rain chip as today.
  expect(rainChip(RAIN, true, LOOP, false)).toEqual({
    text: 'Dry',
    water: false,
    label: 'Dry. Show rain and surface water along the ride',
  });
  expect(
    rainChip(RAIN, true, { ...EPPING, scoringApplied: false }, false).water,
  ).toBe(false);
  const wet = { ...RAIN, text: 'Drizzle possible at start', wet: true };
  expect(rainChip(wet, true, RICHMOND, false).text).toBe(
    'Drizzle possible at start',
  );
  expect(rainChip(RAIN, false, EPPING, false)).toEqual({
    text: 'Dry',
    water: false,
    label: 'Dry. Show rain along the ride',
  });
});
