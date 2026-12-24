import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import report from '../../evaluation/era5/validation.json';
import { era5Source, era5SunshineAt } from '../src/climate/era5-sunshine.ts';
import { compileSeasonalNormal } from '../src/climate/seasonal.ts';
import data from '../src/climate/sunshine.json';
import {
  normalSunshineAt,
  stationSunshineAt,
  sunshineClimateVersion,
  sunshineModelVersion,
  sunshineReferenceAt,
} from '../src/climate/sunshine.ts';
import {
  recommendRides,
  requiredWeatherFor,
} from '../src/recommendations/engine.ts';
import { sunshineComfort } from '../src/recommendations/sunshine-comfort.ts';
import { skyConditions as sky } from '../src/weather/conditions.ts';
import type { Coordinate } from '../src/weather/contracts.ts';
import {
  forecastsFor,
  inputFor,
  makeRoute,
  present,
} from './fixtures/rides.ts';

const richmond = { latitude: 51.44, longitude: -0.29 };
const malaga = { latitude: 36.7, longitude: -4.45 };
const uncovered = { latitude: 0, longitude: 0 };
const christmas = '2026-12-25';
const summer = '2026-07-15';

test('sunshine normals use local daylight, complete monthly records and a bounded search', () => {
  expect(data.stations).toHaveLength(1673);
  for (const station of data.stations) {
    expect(station.monthly).toHaveLength(12);
    expect(station.monthly.every((v) => v >= 0 && v <= 1)).toBe(true);
  }
  const winter = compileSeasonalNormal(christmas);
  expect(normalSunshineAt(richmond, winter)).toBeCloseTo(0.227, 2);
  expect(normalSunshineAt(richmond, compileSeasonalNormal(summer))).toBeCloseTo(
    0.437,
    2,
  );
  expect(normalSunshineAt(malaga, winter)).toBeGreaterThan(0.5);
  expect(normalSunshineAt(uncovered, winter)).toBeNull();
});

test('only missing comfort is discounted, up to half, including custom intervals', () => {
  for (const [normal, relief] of [
    [0, 0.5],
    [0.25, 0.5],
    [0.325, 0.25],
    [0.4, 0],
    [1, 0],
    [null, 0],
  ] as const) {
    expect(sunshineComfort(sky.sunny, 0.3, normal)).toBe(1);
    expect(sunshineComfort(sky.sunnyIntervals, 0.3, normal)).toBeCloseTo(
      0.3 + 0.7 * relief,
    );
    expect(sunshineComfort(sky.overcast, 0.3, normal)).toBeCloseTo(relief);
    expect(sunshineComfort(null, 0.3, normal)).toBeNull();
  }
});

const assess = async ({
  date = christmas,
  timeZone = 'Europe/London',
  enabled = true,
  condition = sky.overcast,
  sunshine = 0.25,
  temperature = 0.15,
  rainChance = 0,
  places = [richmond],
}: {
  date?: string;
  timeZone?: string;
  enabled?: boolean;
  condition?: number | null;
  sunshine?: number;
  temperature?: number;
  rainChance?: number;
  places?: Coordinate[];
} = {}) => {
  const route = await makeRoute();
  route.weatherLocations = places.map((coordinate, i) => ({
    ...present(route.weatherLocations[0]),
    id: `place-${i}`,
    coordinate,
  }));
  route.legs = places.map((coordinate, i) => ({
    ...present(route.legs[0]),
    weatherLocationId: present(route.weatherLocations[i]).id,
    coordinate,
    fromM: (route.distanceM * i) / places.length,
    toM: (route.distanceM * (i + 1)) / places.length,
  }));
  const input = inputFor([route], {
    date,
    timeZone,
    riding: { window: { start: '10:30', end: '11:00' } },
    preferences: {
      temperature: {
        comfortMinC: 16,
        comfortMaxC: 32,
        seasonalTolerance: enabled ? 'cooler-winters' : 'none',
      },
      weights: {
        temperature,
        wind: 0.4,
        dryness: 0.2,
        sunshine,
        clearSkies: 0,
      },
      minimumStandards: { maximumPrecipitationProbability: 0.8 },
    },
  });
  const forecasts = forecastsFor(
    [route],
    (quantity) => {
      if (quantity === 'air-temperature') return 18;
      if (quantity === 'sky-condition') return condition;
      if (quantity === 'probability') return rainChance;
      return 0;
    },
    requiredWeatherFor(input),
    date,
  );
  const result = recommendRides(
    [route],
    input,
    forecasts,
    Date.parse(`${date}T08:00:00Z`),
  );
  return present(result.rankings[0]?.best ?? undefined);
};

test('the shared switch halves the December sunshine loss, preserving the actual forecast', async () => {
  const off = await assess({ enabled: false });
  const winter = await assess();
  expect(off.score).toBe(75);
  expect(winter.score).toBe(87.5);
  expect(winter.pointsLost.sunshine).toBe(12.5);
  expect(winter.factors.sunshine).toBe(50);
  expect(winter.conditions).toEqual(off.conditions);
  expect(winter.conditions.skyConditionShares?.overcast).toBe(1);
  expect(off.sunshineAssessment).not.toHaveProperty('seasonal');
  expect(winter.sunshineAssessment?.seasonal).toEqual({
    source: sunshineClimateVersion,
    coveredDistanceFraction: 1,
    normalDaylightFraction: 0.23,
  });
  expect((await assess({ condition: sky.sunnyIntervals })).score).toBe(96.25);
  expect((await assess({ condition: sky.sunny })).score).toBe(100);
  expect((await assess({ date: summer })).score).toBe(75);
  expect((await assess({ places: [malaga] })).score).toBe(75);
});

test('the same non-sunshine loss is preserved, including hard limits', async () => {
  // Hold other losses at 6.4 using a controlled rain forecast.
  const off = await assess({ enabled: false, rainChance: 0.4 });
  const on = await assess({ rainChance: 0.4 });
  expect(off.score).toBe(68.6);
  expect(on.score).toBe(81.1);
  expect(on.pointsLost.dryness).toBe(off.pointsLost.dryness);
  expect((await assess({ rainChance: 0.95 })).standards.status).toBe('below');
});

test('coverage is local to each leg and independent of sky evidence and temperature weight', async () => {
  const missing = await assess({ places: [uncovered] });
  expect(missing.score).toBe(75);
  expect(missing.sunshineAssessment?.seasonal?.coveredDistanceFraction).toBe(0);
  const partial = await assess({ places: [richmond, uncovered] });
  expect(partial.sunshineAssessment?.seasonal?.coveredDistanceFraction).toBe(
    0.5,
  );
  expect(partial.factors.sunshine).toBe(25);
  expect(partial.score).toBeCloseTo(79.69);
  const unknown = await assess({ condition: null });
  expect(unknown.score).toBe(
    (await assess({ condition: null, enabled: false })).score,
  );
  expect(unknown.sunshineAssessment?.status).toBe('unavailable');
  expect(unknown.factors.sunshine).toBeNull();
  expect(unknown.pointsLost.sunshine).toBeNull();
  expect((await assess({ sunshine: 0 })).sunshineAssessment).toBeNull();
  const nice = { sunshine: 0.12, temperature: 0 };
  const base = await assess({ ...nice, enabled: false });
  expect((await assess(nice)).pointsLost.sunshine).toBeCloseTo(
    (base.pointsLost.sunshine ?? 0) / 2,
    1,
  );
});

const seattle = { latitude: 47.6, longitude: -122.33 };

test('the bundled ERA5 grid and WMO reference match the validated versions', async () => {
  const sha = async (name: string) =>
    createHash('sha256')
      .update(
        await Bun.file(
          new URL(`../src/climate/${name}.json`, import.meta.url),
        ).bytes(),
      )
      .digest('hex');
  expect(await sha('sunshine')).toBe(report.stationHash);
  expect(await sha('era5-sunshine')).toBe(report.gridHash);
  expect(report.version).toBe(era5Source.version);
  expect(report.calibrated.pass).toBe(true);
  expect(report.outOfFold.pass).toBe(true);
  expect(report.physicalAllStations.all.months).toBe(data.stations.length * 12);
});

test('WMO keeps precedence at every station and remains independent of the grid', () => {
  const winter = compileSeasonalNormal(christmas);
  for (const station of data.stations) {
    const reference = sunshineReferenceAt(station, winter);
    expect(reference?.grid).toBe(false);
    expect(reference?.fraction).toBe(
      stationSunshineAt(station, winter) ?? undefined,
    );
  }
  expect(era5SunshineAt(richmond, winter)).not.toBe(
    normalSunshineAt(richmond, winter),
  );
  expect(stationSunshineAt(seattle, winter)).toBeNull();
});

test('ERA5 uses local months, interpolates across the date line and year boundary and preserves missing cells', () => {
  const dec = compileSeasonalNormal('2026-12-15');
  const jan = compileSeasonalNormal('2027-01-15');
  const july = compileSeasonalNormal(summer);
  const melbourne = { latitude: -37.67, longitude: 144.83 };
  expect(era5SunshineAt(seattle, dec)).toBeCloseTo(0.2401, 3);
  expect(era5SunshineAt(seattle, july)).toBeCloseTo(0.5688, 3);
  expect(era5SunshineAt(melbourne, dec)).toBeCloseTo(0.5116, 3);
  expect(era5SunshineAt(melbourne, july)).toBeCloseTo(0.3911, 3);
  const left = era5SunshineAt(seattle, dec) ?? NaN;
  const right = era5SunshineAt(seattle, jan) ?? NaN;
  expect(
    era5SunshineAt(seattle, compileSeasonalNormal('2027-01-01')),
  ).toBeCloseTo(left + (17 * (right - left)) / 31, 10);
  const fiji = (longitude: number) =>
    era5SunshineAt({ latitude: -16.7, longitude }, dec);
  expect(fiji(180)).not.toBeNull();
  expect(fiji(180)).toBe(fiji(-180));
  expect(fiji(179.99999)).toBeCloseTo(fiji(-179.99999) ?? NaN, 4);
  expect(era5SunshineAt({ latitude: 68, longitude: 24 }, dec)).toBeNull();
  expect(era5SunshineAt(uncovered, dec)).toBeNull();
});

test('a modelled section follows the same switch, forecast, weights and limits as a station', async () => {
  const local = { places: [seattle], timeZone: 'America/Los_Angeles' };
  const off = await assess({ ...local, enabled: false });
  const winter = await assess({ ...local });
  expect(off.score).toBe(75);
  expect(winter.score).toBe(87.5);
  expect(winter.conditions).toEqual(off.conditions);
  expect(winter.sunshineAssessment?.seasonal).toMatchObject({
    source: era5Source.version,
    grid: era5Source,
    coveredDistanceFraction: 1,
    gridDistanceFraction: 1,
    stationDistanceFraction: 0,
  });
  expect((await assess({ ...local, date: summer })).score).toBe(75);
  expect((await assess({ ...local, condition: sky.sunny })).score).toBe(100);
  expect(
    (await assess({ ...local, condition: null })).pointsLost.sunshine,
  ).toBeNull();
  expect(
    (await assess({ ...local, sunshine: 0 })).sunshineAssessment,
  ).toBeNull();
  expect((await assess({ ...local, rainChance: 0.95 })).standards.status).toBe(
    'below',
  );
});

test('mixed rides credit stations and the grid only for their own sections', async () => {
  const waterford = { latitude: 52.25, longitude: -7 };
  const mixed = await assess({ places: [richmond, waterford, uncovered] });
  const seasonal = mixed.sunshineAssessment?.seasonal;
  expect(seasonal?.source).toBe(sunshineModelVersion);
  expect(seasonal?.grid).toEqual(era5Source);
  expect(seasonal?.coveredDistanceFraction).toBeCloseTo(2 / 3, 10);
  expect(seasonal?.gridDistanceFraction).toBeCloseTo(1 / 3, 10);
  expect(seasonal?.stationDistanceFraction).toBeCloseTo(1 / 3, 10);
  expect(mixed.factors.sunshine).toBeCloseTo(100 / 3, 2);
});
