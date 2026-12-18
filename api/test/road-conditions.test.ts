import { expect, test } from 'bun:test';
import { HOUR } from '../src/ground/contracts.ts';
import { assessRoads, nextDrier } from '../src/roads/assessment.ts';
import { dryingIndex, roadTimeline, trialPenalty } from '../src/roads/model.ts';
import { MAX_CELLS, planRoadSamples } from '../src/roads/sampling.ts';
import {
  type RoadHour,
  type RoadWeather,
  TRACK_HISTORY,
} from '../src/roads/weather.ts';
import { groundRoute } from './fixtures/ground.ts';

const point = { latitude: 51.5, longitude: -0.1 };
const base = Date.parse('2026-06-21T12:00:00Z');
const iso = (offset: number) => new Date(base + offset * HOUR).toISOString();
const clear = (offset: number): RoadHour => ({
  forecastStart: iso(offset),
  temperature: 20,
  temperatureDewPoint: 9,
  humidity: 0.5,
  cloudCover: 0,
  windSpeed: 12,
  precipitationAmount: 0,
  precipitationType: 'clear',
  conditionCode: 'Clear',
});
const rain = (mm: number): Partial<RoadHour> => ({
  precipitationAmount: mm,
  precipitationType: 'rain',
  conditionCode: 'Rain',
});
const evidence = (
  changes: Record<number, Partial<RoadHour> | null> = {},
): RoadWeather => {
  const hours = new Map<number, RoadHour>();
  for (let i = -TRACK_HISTORY; i < 6; i++) {
    if (changes[i] !== null)
      hours.set(base + i * HOUR, { ...clear(i), ...changes[i] });
  }
  return { hours, retrievedAt: base, expiresAt: base + HOUR };
};
const timeline = (weather: RoadWeather) =>
  roadTimeline(point, weather, base, base + 6 * HOUR, base);

test('season, cloud, daylight and warm moving dry air affect the drying index', () => {
  const h = clear(0);
  const summer = dryingIndex(h, point);
  const winter = dryingIndex(
    { ...h, forecastStart: '2026-12-21T12:00:00Z' },
    point,
  );
  expect(summer).toBeGreaterThan(winter);
  expect(winter).toBeGreaterThan(dryingIndex(clear(12), point));
  for (const change of [
    { cloudCover: 1 },
    { humidity: 0.95 },
    { windSpeed: 0 },
    { temperature: 2 },
  ])
    expect(summer).toBeGreaterThan(dryingIndex({ ...h, ...change }, point));
});

test('film drains quickly in sun while older accumulated rain persists on gravel and earth', () => {
  const read = timeline(evidence({ [-1]: rain(10) }));
  expect(read('paved', base).condition).toBe('wet');
  expect(read('paved', base + HOUR)).toMatchObject({
    condition: 'dry',
    rain24hMm: 10,
    completedDryHours: 1,
  });
  expect(read('gravel', base + HOUR).condition).toBe('damp');
  expect(read('earth', base + HOUR).condition).toBe('wet');
  expect(read('unknown', base + HOUR)).toMatchObject({
    condition: 'unknown',
    range: { faster: 'dry', slower: 'wet' },
  });
  expect(read('unpaved', base + HOUR)).toMatchObject({
    condition: 'unknown',
    range: { faster: 'damp', slower: 'wet' },
  });
  expect(read('unknown', base).condition).toBe('wet');
  const oldStorm = timeline(evidence({ [-45]: rain(40), [-32]: rain(10) }));
  expect(oldStorm('paved', base)).toMatchObject({
    condition: 'dry',
    rain24hMm: 0,
  });
  expect(oldStorm('gravel', base).condition).toBe('wet');
  expect(
    timeline(evidence({ [-1]: rain(0.05) }))('paved', base).condition,
  ).toBe('damp');
});

test('use the last completed hour at each midpoint and never add rain after passage', () => {
  const read = timeline(evidence({ 1: rain(8), 3: null }));
  expect(read('paved', base + HOUR - 1)).toMatchObject({
    condition: 'dry',
    rain24hMm: 0,
    completedDryHours: 72,
  });
  expect(read('paved', base + HOUR)).toEqual({
    condition: 'unknown',
    reason: 'rain-during-arrival-hour',
  });
  expect(read('paved', base + 2 * HOUR)).toMatchObject({
    condition: 'wet',
    rain24hMm: 8,
  });
  expect(read('paved', base + 4 * HOUR).condition).toBe('unknown');
  const { summary, sections } = assessRoads(
    [0, 1, 2].map((i) => ({
      fromM: i * 10000,
      toM: (i + 1) * 10000,
      surface: 'paved',
      cellId: 'x',
    })),
    new Map([['x', read]]),
    base,
    10,
    true,
  );
  expect(summary.distanceM).toEqual({
    dry: 10000,
    unknown: 10000,
    wet: 10000,
    damp: 0,
  });
  expect(summary.meanRainLast24hMm).toBe(4);
  expect(summary.status).toBe('partial');
  expect(summary.proposedPenaltyPoints).toBeNull();
  expect(sections[2]).toMatchObject({
    arrivalAt: iso(2.5),
    evidenceThrough: iso(2),
  });
});

test('incomplete, stale, frozen and out-of-range evidence cannot imply dry conditions', () => {
  const data = evidence();
  for (const weather of [
    evidence({ [-6]: null }),
    evidence({ 0: null }),
    { ...data, expiresAt: base },
    { ...data, retrievedAt: base + HOUR },
    evidence({ [-46]: { temperature: 0 } }),
    evidence({ [-3]: { conditionCode: 'Snow' } }),
    evidence({ 0: { precipitationType: 'sleet', precipitationAmount: 1 } }),
  ])
    expect(timeline(weather)('paved', base).condition).toBe('unknown');
  const short = timeline(evidence({ [-80]: null }));
  expect(short('paved', base).condition).toBe('dry');
  expect(short('compacted', base).reason).toBe('incomplete-history');
  expect(short('paved', base + 7 * HOUR).reason).toBe('outside-coverage');
  expect(
    timeline(evidence({ 0: { humidity: 0.98, temperatureDewPoint: 19 } }))(
      'paved',
      base,
    ),
  ).toMatchObject({ condition: 'damp', dew: true });
});

test('the trial retains the ten-point anchor and the agreed damp weighting', () => {
  expect(90 - trialPenalty(60000, 48000, 0, 3000)).toBe(80);
  expect(trialPenalty(60000, 60000, 0, 60000)).toBe(10);
  expect(trialPenalty(60000, 24000, 12000, 24000)).toBe(5.6);
  expect(trialPenalty(60000, 0, 12000, 0)).toBe(0.4);
  expect(trialPenalty(60000, 0, 0, 0)).toBe(0);
  expect(trialPenalty(60000, 3000, 0, 1000)).toBeLessThan(
    trialPenalty(60000, 3000, 0, 3000),
  );
});

test('exclude transport, preserve gaps and keep separate wet stretches across transport', () => {
  const route = groundRoute();
  if (!route.surface) throw new Error('Missing fixture');
  route.surface.sections = [
    { fromM: 0, toM: 300, surface: 'paved', sourceCode: 'p' },
    { fromM: 300, toM: 500, surface: 'non-cycling', sourceCode: 'f' },
    { fromM: 600, toM: 1000, surface: 'gravel', sourceCode: 'g' },
  ];
  const plan = planRoadSamples([route]);
  const parts = plan.sections.get(route.id) ?? [];
  const read = timeline(evidence({ [-1]: rain(10) }));
  const cells = new Map(plan.cells.map((c) => [c.id, read]));
  const assess = (i: number) =>
    assessRoads(parts, cells, base + i * HOUR, 20).summary;
  const wet = assess(0);
  expect(wet.cyclingM).toBe(800);
  expect(wet.longestWetStretch).toMatchObject({
    fromM: 500,
    toM: 1000,
    distanceM: 500,
  });
  expect(wet.bySurfaceM.gravel?.wet).toBe(400);
  expect(wet.unresolvedSurfaceM).toBe(100);
  expect(assess(1).proposedPenaltyPoints).toBeNull();
  const dry = assessRoads(
    parts,
    new Map(plan.cells.map((c) => [c.id, timeline(evidence())])),
    base,
    20,
  ).summary;
  expect(
    nextDrier(wet, iso(0), [iso(-1), iso(1), iso(3)], (at) =>
      at === iso(1) ? assess(1) : dry,
    )?.departureAt,
  ).toBe(iso(3));
  expect(nextDrier(wet, iso(0), [iso(1)], () => assess(1))).toBeNull();
  expect(assessRoads([], cells, base, 20).summary.status).toBe(
    'not-applicable',
  );
});

test('share one bounded, order-independent sample plan, reserving history for possible unsealed sections', () => {
  const routes = [-2, -1, 0, 1].map((lon) => groundRoute('paved', lon));
  const nearby = groundRoute('unknown', -2);
  const simple = planRoadSamples([...routes, nearby]);
  expect(simple.cells).toHaveLength(4);
  expect(simple.cells.filter((c) => c.longHistory)).toHaveLength(1);
  for (const route of routes) {
    const leg = route.legs[0];
    if (!leg) throw new Error('Missing leg');
    route.legs = Array.from({ length: 40 }, (_, i) => ({
      ...leg,
      fromM: i * 25,
      toM: (i + 1) * 25,
      coordinate: { ...leg.coordinate, latitude: 49 + i * 0.2 },
    }));
  }
  const plan = planRoadSamples(routes);
  expect(plan.cells).toHaveLength(MAX_CELLS);
  expect(plan.cells).toEqual(planRoadSamples([...routes].reverse()).cells);
  for (const parts of plan.sections.values()) {
    expect(parts.some((p) => p.cellId)).toBe(true);
    expect(parts.some((p) => !p.cellId)).toBe(true);
  }
});

test('merge adjacent cycling stretches of equal condition across surfaces but never across transport', () => {
  const cells = new Map([
    ['wet', timeline(evidence({ [-1]: rain(1) }))],
    ['dry', timeline(evidence())],
  ]);
  const { summary } = assessRoads(
    [
      { fromM: 0, toM: 300, cellId: 'wet', surface: 'paved' },
      { fromM: 300, toM: 400, cellId: 'wet', surface: 'gravel' },
      { fromM: 500, toM: 600, cellId: 'wet', surface: 'paved' },
      { fromM: 600, toM: 800, cellId: 'dry', surface: 'paved' },
      { fromM: 800, toM: 1000, cellId: null, surface: 'paved' },
    ],
    cells,
    base,
    20,
  );
  expect(summary.stretches).toEqual([
    { fromM: 0, toM: 400, condition: 'wet' },
    { fromM: 500, toM: 600, condition: 'wet' },
    { fromM: 600, toM: 800, condition: 'dry' },
    { fromM: 800, toM: 1000, condition: 'unknown' },
  ]);
  expect(summary.stretchesTruncated).toBe(false);
  expect(summary.proposedPenaltyPoints).toBeNull();
  const long = assessRoads(
    Array.from({ length: 150 }, (_, i) => ({
      fromM: i * 100,
      toM: i * 100 + (i === 149 ? 100 : 90),
      surface: 'paved',
      cellId: i % 2 ? 'dry' : 'wet',
    })),
    cells,
    base,
    20,
  ).summary;
  expect(long.stretches).toHaveLength(128);
  expect(long.stretchesTruncated).toBe(true);
  expect(long.stretches.at(-1)?.toM).toBe(15000);
  expect(long.cyclingM).toBe(13510);
  expect(long.distanceM.wet).toBe(6750);
});

test('use only the last consecutive rain event before departure, weighted by assessed cycling distance', () => {
  const parts = [
    { fromM: 0, toM: 5000, cellId: 'a', surface: 'paved' },
    { fromM: 5000, toM: 20000, cellId: 'b', surface: 'paved' },
    { fromM: 20000, toM: 25000, cellId: null, surface: 'unknown' },
  ];
  const cells = new Map([
    ['a', timeline(evidence({ [-8]: rain(12), [-4]: rain(2), [-3]: rain(2) }))],
    ['b', timeline(evidence({ [-3]: rain(8), 0: rain(7) }))],
  ]);
  const { summary } = assessRoads(parts, cells, base + HOUR / 2, 10);
  expect(summary.lastRainEndedAt).toBe(iso(-2));
  expect(summary.lastRainEventMm).toBe(7);
  expect(summary.meanRainLast24hMm).toBe(15.25);
  const onlyA = (hour: number) =>
    assessRoads(
      parts.slice(0, 1),
      new Map([['a', timeline(evidence({ [hour]: rain(4) }))]]),
      base,
      20,
    ).summary;
  expect(onlyA(-72).lastRainEndedAt).toBe(iso(-71));
  expect(onlyA(-73).lastRainEndedAt).toBeNull();
  expect(onlyA(-73).lastRainEventMm).toBeNull();
  expect(
    assessRoads(parts, new Map(), base, 20).summary.lastRainEndedAt,
  ).toBeNull();
});
