import { expect, test } from 'bun:test';
import { temperatureForDate } from '../src/climate/apple-temperature.ts';
import { monthlyClimateAt, seasonalNormal } from '../src/climate/seasonal.ts';
import { DAY } from '../src/ground/contracts.ts';
import { cellFor } from '../src/ground/spatial.ts';
import { recommendRides } from '../src/recommendations/engine.ts';
import {
  createScoreReplay,
  replayScore,
} from '../src/recommendations/replay.ts';
import { prepareHistory } from '../src/rides/overlap.ts';
import { parseTemperatureStatistics } from '../src/weather/temperature-statistics.ts';
import {
  defaultValue,
  forecastsFor,
  inputFor,
  makeRoute,
  now,
  present,
} from './fixtures/rides.ts';

const sydney = { latitude: -33.87, longitude: 151.21 };
const uk = { latitude: 51.46, longitude: -0.3 };
const cell = cellFor(sydney);
const readTime = now.getTime() / 1000;
const metadata = {
  latitude: cell.latitude,
  longitude: cell.longitude,
  readTime,
  expireTime: readTime + 86400,
  temporarilyUnavailable: false,
};
const maximumC = [27, 26, 25, 22, 20, 17, 16, 18, 20, 21, 23, 25];
const months = maximumC.map((max, i) => ({
  month: i + 1,
  temperature: { max, min: max - 10 },
}));
const data = { baselineStart: 0, metadata, months };

test('WeatherKit statistics must be local, complete, current and internally consistent', () => {
  for (const invalid of [
    { ...data, baselineStart: 1234 },
    { ...data, metadata: { ...metadata, temporarilyUnavailable: true } },
    { ...data, metadata: { ...metadata, latitude: 0 } },
    { ...data, metadata: { ...metadata, expireTime: readTime } },
    { ...data, metadata: { ...metadata, readTime: readTime + 600 } },
    { ...data, months: months.slice(1) },
    { ...data, months: [months[1], ...months.slice(1)] },
    {
      ...data,
      months: [
        { month: 1, temperature: { max: 23, min: 27 } },
        ...months.slice(1),
      ],
    },
    {
      ...data,
      months: [
        { month: 1, temperature: { max: Infinity, min: 12 } },
        ...months.slice(1),
      ],
    },
  ])
    expect(parseTemperatureStatistics(invalid, cell, now.getTime())).toBeNull();
  expect(
    parseTemperatureStatistics(data, cell, now.getTime() + DAY),
  ).toBeNull();
  expect(
    parseTemperatureStatistics(
      {
        ...data,
        months: months.toReversed(),
        metadata: { ...metadata, expireTime: readTime + 172800 },
      },
      cell,
      now.getTime(),
    ),
  ).toEqual({
    maximumC,
    minimumC: maximumC.map((v) => v - 10),
    expiresAt: now.getTime() + DAY,
  });
});

test('southern seasons use local month anchors, with raw calendar months for display and UK cells taking precedence', async () => {
  const base = await makeRoute();
  const leg = present(base.legs[0]);
  const routes = [
    {
      ...base,
      legs: [
        { ...leg, coordinate: uk },
        { ...leg, coordinate: sydney },
      ],
    },
  ];
  const stats = parseTemperatureStatistics(data, cell, now.getTime());
  if (!stats) throw new Error('Invalid fixture');
  const monthly = new Map([
    [cell.id, stats],
    [cellFor(uk).id, stats],
  ]);
  expect(temperatureForDate(monthly, routes, '2026-07-15')).toEqual({
    [cell.id]: { normalMaximumC: 16, averageHighC: 16, averageLowC: 6 },
  });
  expect(temperatureForDate(monthly, routes, '2027-01-01')).toEqual({
    [cell.id]: {
      normalMaximumC: 25 + 2 * (17 / 31),
      averageHighC: 27,
      averageLowC: 17,
    },
  });
});

test('a mixed route keeps the UK reference and replays local scoring without storing annual tables', async () => {
  const base = await makeRoute();
  const leg = present(base.legs[0]);
  const coords = [uk, { latitude: 48.86, longitude: 2.35 }];
  const locations = coords.map((coordinate, i) => ({
    id: String(i),
    distanceM: i * 2000,
    coordinate,
  }));
  const routes = [
    {
      ...base,
      distanceM: 4000,
      weatherLocations: locations,
      legs: locations.map(({ id, coordinate }, i) => ({
        ...leg,
        weatherLocationId: id,
        coordinate,
        fromM: i * 2000,
        toM: i * 2000 + 2000,
      })),
    },
  ];
  const input = inputFor(routes, {
    preferences: {
      temperature: {
        seasonalTolerance: 'cooler-winters',
        comfortMinC: 16,
        comfortMaxC: 32,
      },
    },
  });
  const forecasts = forecastsFor(routes, (q) =>
    q === 'air-temperature' ? 13 : defaultValue(q),
  );
  const history = prepareHistory(
    routes,
    input.preferences.recentRides,
    null,
    now.toISOString(),
    now.toISOString(),
  );
  const values = {
    maximumC: Array(12).fill(8),
    minimumC: Array(12).fill(2),
    expiresAt: now.getTime() + DAY,
  };
  const monthly = new Map(coords.map((point) => [cellFor(point).id, values]));
  const apple = temperatureForDate(monthly, routes, input.date);
  const result = recommendRides(
    routes,
    input,
    forecasts,
    now.getTime(),
    10000,
    3,
    history,
    undefined,
    undefined,
    undefined,
    undefined,
    apple,
  );
  const best = present(result.rankings[0]?.best ?? undefined);
  const seasonal = best.temperatureAssessment.seasonal;
  expect(seasonal.status).toBe('complete');
  expect(seasonal.normalMaximumC?.minimum).toBe(8);
  expect(seasonal.normalMaximumC?.maximum).toBeCloseTo(
    seasonalNormal(monthlyClimateAt(uk) ?? [], input.date) ?? 0,
    1,
  );
  expect(seasonal.source?.version).toMatch(/haduk.*weatherkit/);
  expect(best.temperatureAlongRide?.usual?.source.version).toMatch(
    /haduk.*weatherkit/,
  );
  const replay = createScoreReplay(
    routes,
    input,
    forecasts,
    now.getTime(),
    10000,
    3,
    history,
    result,
    undefined,
    undefined,
    apple,
  );
  expect(Object.values(replay.appleTemperature ?? {})).toEqual([
    { normalMaximumC: 8, averageHighC: 8, averageLowC: 2 },
  ]);
  expect(
    replayScore(JSON.parse(JSON.stringify(replay))).rankings[0]?.best,
  ).toEqual(best);
});
