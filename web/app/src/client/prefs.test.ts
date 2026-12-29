import { describe, expect, test } from 'bun:test';
import { MI } from '@ride-on/core/format';
import {
  applyPatch,
  backBy,
  backTimes,
  COLDEST,
  distanceScale,
  dragged,
  FIRST_DISTANCE,
  floorText,
  grab,
  HOTTEST,
  isPaused,
  joinPatches,
  leaveAt,
  leaveTimes,
  monthBars,
  monthlyFloor,
  monthsOf,
  oneFloor,
  pageOf,
  pathOf,
  pausedText,
  rainOptions,
  rainValue,
  rampColour,
  rescores,
  scoringKey,
  stepLimit,
  stepSpeed,
  temperatureFits,
  type User,
  windFits,
} from './prefs.ts';
import { KM, type Show, showOf } from './units.ts';
import type { Conditions, Recommendations } from './view.ts';

const MILES: Show = { temperature: '°F', wind: 'mph', distance: 'mi' };

const user = {
  weatherProviderId: 'automatic',
  preferenceLevels: { sunshine: 'nice', rain: 'avoid' },
  settings: {
    display: { unit: 'km' },
    preferences: {
      distance: { minKm: 30, maxKm: 60 },
      temperature: { comfortMinC: 16, comfortMaxC: 24 },
      minimumStandards: {
        minimumTemperature: { kind: 'fixed', valueC: 3 },
        maximumGustKph: 45,
      },
    },
  },
} as unknown as User;

const ride = (
  routeId: string,
  score: number,
  conditions: Partial<Conditions>,
) => ({
  routeId,
  routeName: routeId,
  best: { score, conditions },
});
const recs = (...rankings: ReturnType<typeof ride>[]) =>
  ({ rankings }) as unknown as Recommendations;

describe('pages', () => {
  test('have a URL each', () => {
    for (const page of ['home', 'temperature', 'wind', 'library'] as const)
      expect(pageOf(pathOf(page))).toBe(page);
  });

  test('that do not exist are not preferences', () => {
    expect(pageOf('/preferences/nope')).toBeNull();
    expect(pageOf('/')).toBeNull();
  });
});

describe('saving', () => {
  test('changes only what the patch names', () => {
    const next = applyPatch(user, {
      preferences: { temperature: { comfortMinC: 10 } },
    } as Parameters<typeof applyPatch>[1]);
    expect(next.settings.preferences.temperature).toMatchObject({
      comfortMinC: 10,
      comfortMaxC: 24,
    });
    expect(next.settings.preferences.minimumStandards.maximumGustKph).toBe(45);
    expect(user.settings.preferences.temperature.comfortMinC).toBe(16);
  });

  test('takes a limit away with null', () => {
    const next = applyPatch(user, {
      preferences: { minimumStandards: { minimumTemperature: null } },
    });
    expect(
      next.settings.preferences.minimumStandards.minimumTemperature,
    ).toBeNull();
    expect(next.settings.preferences.minimumStandards.maximumGustKph).toBe(45);
  });

  test('keeps levels and the forecast source outside the settings', () => {
    const next = applyPatch(user, {
      weatherProviderId: 'met-office',
      preferenceLevels: { rain: 'light-ok' },
    } as Parameters<typeof applyPatch>[1]);
    expect(next.weatherProviderId).toBe('met-office');
    expect(next.preferenceLevels).toMatchObject({
      sunshine: 'nice',
      rain: 'light-ok',
    });
    expect(next.settings).toEqual(user.settings);
  });

  test('joins changes, and replaces a range or a monthly limit whole', () => {
    const joined = joinPatches(
      {
        preferences: {
          distance: { minKm: 10, maxKm: 20 },
          minimumStandards: {
            minimumTemperature: monthlyFloor([1, 2]),
            maximumGustKph: 30,
          },
        },
      } as Parameters<typeof joinPatches>[0],
      {
        preferences: {
          distance: { minKm: 40, maxKm: 80 },
          minimumStandards: {
            minimumTemperature: { kind: 'fixed', valueC: 5 },
          },
        },
      } as Parameters<typeof joinPatches>[1],
    );
    expect(joined.preferences).toEqual({
      distance: { minKm: 40, maxKm: 80 },
      minimumStandards: {
        minimumTemperature: { kind: 'fixed', valueC: 5 },
        maximumGustKph: 30,
      },
    } as NonNullable<typeof joined.preferences>);
  });

  test('asks for new scores for anything but units', () => {
    expect(rescores({ units: { temperature: 'F' } } as never)).toBe(false);
    expect(rescores({ display: { unit: 'mi' } } as never)).toBe(false);
    expect(rescores({ weatherProviderId: 'automatic' } as never)).toBe(true);
  });
});

describe('pause', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  const pause = (until: string | null, resumesAt: string | null) =>
    ({ pause: { until, resumesAt } }) as Pick<User, 'pause'>;

  test('runs until the API says it ends', () => {
    expect(isPaused(null, now)).toBe(false);
    expect(isPaused({ pause: null }, now)).toBe(false);
    expect(isPaused(pause(null, null), now)).toBe(true);
    expect(isPaused(pause('2026-12-28', '2026-12-28T00:00:00Z'), now)).toBe(
      true,
    );
    expect(isPaused(pause('2026-12-25', '2026-12-25T00:00:00Z'), now)).toBe(
      false,
    );
  });

  test('says when it ends', () => {
    expect(pausedText('2026-12-28').title).toBe(
      'Ride On is paused until Mon 28 Dec',
    );
    expect(pausedText(null)).toEqual({
      title: 'Ride On is paused until you turn it back on',
      text: 'No forecasts, scores or alerts until you resume. Your routes stay here to browse.',
    });
  });
});

describe('limits', () => {
  test('pass their open end to None and come back from it', () => {
    expect(stepLimit(-9, -1, COLDEST)).toBe(-10);
    expect(stepLimit(-10, -1, COLDEST)).toBeNull();
    expect(stepLimit(null, -1, COLDEST)).toBeNull();
    expect(stepLimit(null, 1, COLDEST)).toBe(-10);
    expect(stepLimit(20, 1, COLDEST)).toBe(20);
    expect(stepLimit(40, 1, HOTTEST)).toBeNull();
    expect(stepLimit(null, -1, HOTTEST)).toBe(40);
  });

  test('never appear for a month the rider left out', () => {
    const months = monthsOf({
      kind: 'monthly',
      valuesC: { '1': -2, '12': 1 },
      fallbackC: null,
    });
    expect(months[0]).toBe(-2);
    expect(months[1]).toBeNull();
    expect(monthlyFloor(months)).toEqual({
      kind: 'monthly',
      valuesC: { '1': -2, '12': 1 },
      fallbackC: null,
    });
    expect(monthsOf(null).every((value) => value === null)).toBe(true);
  });

  test('go back to one for the year', () => {
    const months = monthsOf(monthlyFloor([-2, null, 4]));
    expect(oneFloor(months, 0)).toEqual({ kind: 'fixed', valueC: -2 });
    expect(oneFloor(months, 1)).toEqual({ kind: 'fixed', valueC: -2 });
    expect(oneFloor([null, null], 1)).toBeNull();
  });

  test('read in the rider’s degrees', () => {
    expect(floorText(null, 0, KM)).toBe('None');
    expect(floorText({ kind: 'fixed', valueC: 3 }, 0, KM)).toBe('3°');
    expect(floorText({ kind: 'fixed', valueC: 5 }, 0, MILES)).toBe('41°');
    expect(floorText(monthlyFloor([-2]), 0, KM)).toBe('-2° in Jan');
    expect(monthBars([null, 5], KM)).toMatchObject([
      { text: '–', label: 'January, no limit' },
      { text: '5°', label: 'February, 5 degrees' },
    ]);
  });
});

describe('ride', () => {
  test('steps speed by whole numbers in the rider’s unit', () => {
    expect(stepSpeed(20, 1, KM)).toBe(21);
    expect(stepSpeed(50, 1, KM)).toBe(50);
    expect(stepSpeed(20, 1, MILES)).toBeCloseTo(13 * MI, 1);
  });

  test('keeps an hour between leaving and being back', () => {
    const window = { start: '09:00', end: '12:00' };
    expect(leaveAt(window, '11:30')).toEqual({ start: '11:30', end: '12:30' });
    expect(leaveAt(window, '10:00')).toEqual({ start: '10:00', end: '12:00' });
    expect(backBy(window, '09:30')).toEqual({ start: '08:30', end: '09:30' });
    expect(leaveTimes('09:00').at(-1)).toBe('20:00');
    expect(backTimes('12:00')[0]).toBe('06:00');
    expect(leaveTimes('09:07')).toContain('09:07');
  });

  test('scales distance to the rider’s own range', () => {
    const km = distanceScale({ minKm: 30, maxKm: 60 }, KM);
    expect(km).toMatchObject({ from: 30, to: 60, high: 100, text: '30–60 km' });
    expect(distanceScale({ minKm: 30, maxKm: 180 }, KM).high).toBe(200);
    const miles = distanceScale(FIRST_DISTANCE(MILES), MILES);
    expect(miles.text).toBe('20–40 mi');
    expect(miles.range(20, 40)).toEqual({ minKm: 32.19, maxKm: 64.37 });
  });

  test('keeps a chance of rain that is not on the menu', () => {
    expect(rainValue(null)).toBe('any');
    expect(rainValue(0.4)).toBe('40');
    expect(rainOptions('40')).toHaveLength(5);
    expect(rainOptions('35').at(-1)).toEqual({ value: '35', label: '35%' });
  });
});

describe('how the routes fit', () => {
  test('the ideal temperature', () => {
    const fits = temperatureFits(
      recs(
        ride('warm', 60, {
          temperatureC: { minimum: 18, maximum: 27 },
        } as never),
        ride('good', 90, {
          temperatureC: { minimum: 17, maximum: 22 },
        } as never),
        ride('cold', 40, {
          temperatureC: { minimum: 9, maximum: 14 },
        } as never),
      ),
      { comfortMinC: 16, comfortMaxC: 24 },
      KM,
    );
    expect(fits.map(({ id, ok, text }) => [id, ok, text])).toEqual([
      ['good', true, 'In range'],
      ['warm', false, '3° over'],
      ['cold', false, '7° under'],
    ]);
    expect(rampColour(-20)).toBe(rampColour(-5));
    expect(rampColour(50)).toBe(rampColour(33));
  });

  test('the wind, gusts first', () => {
    const wind = { head: 15, cross: 20, gust: 35 };
    const fits = (conditions: Partial<Conditions>) =>
      windFits(recs(ride('r', 80, conditions)), wind, KM)[0];
    const headwind = {
      headwind: 0.6,
      crosswind: 0.2,
      tailwind: 0.2,
    } as Conditions['windDistanceFractions'];
    expect(
      fits({
        averageWindSpeedKph: 18,
        maximumGustKph: 30,
        windDistanceFractions: headwind,
      }),
    ).toMatchObject({
      ok: false,
      text: '3 over',
      sub: '18 km/h · gusts 30 km/h',
    });
    expect(
      fits({
        averageWindSpeedKph: 18,
        maximumGustKph: 41,
        windDistanceFractions: headwind,
      }),
    ).toMatchObject({ ok: false, text: '6 over', sub: 'Gusts 41 km/h' });
    expect(
      fits({
        averageWindSpeedKph: 12,
        maximumGustKph: 30,
        windDistanceFractions: headwind,
      }),
    ).toMatchObject({ ok: true, text: 'In range' });
  });
});

describe('the wind dial', () => {
  const wind = { head: 15, cross: 20, gust: 35 };

  test('picks up the edge under the pointer', () => {
    expect(grab(0, -36, wind)).toBe('head');
    expect(grab(48, 0, wind)).toBe('cross');
    expect(grab(-48, 0, wind)).toBe('cross');
    expect(grab(0, 84, wind)).toBe('gust');
    expect(grab(0, 84, { ...wind, gust: null })).toBeNull();
  });

  test('reads a dragged edge as a speed, within its limits', () => {
    expect(dragged('head', 0, -48)).toBe(20);
    expect(dragged('head', 0, 48)).toBe(5);
    expect(dragged('cross', -72, 0)).toBe(30);
    expect(dragged('gust', 0, 400)).toBe(50);
  });
});

describe('units', () => {
  test('come from the account', () => {
    expect(
      showOf(
        {
          display: { unit: 'mi' },
          units: { temperature: 'F', windSpeed: 'mph' },
        },
        'en-AU',
      ),
    ).toEqual(MILES);
  });

  test('fall back to the browser’s region until they are saved', () => {
    expect(showOf({ display: { unit: 'km' } }, 'en-US').temperature).toBe('°F');
    expect(showOf(undefined, 'fr-FR')).toEqual(KM);
  });
});

test('saved scores are only reused for the same rider, scoring settings and lines', () => {
  const key = scoringKey(user, ['a:1', 'b:2']);
  expect(scoringKey(user, ['b:2', 'a:1'])).toBe(key);
  expect(
    scoringKey(applyPatch(user, { display: { unit: 'mi' } } as never), [
      'a:1',
      'b:2',
    ]),
  ).toBe(key);
  expect(scoringKey(user, ['a:2', 'b:2'])).not.toBe(key);
  expect(scoringKey({ ...user, id: 'another' }, ['a:1', 'b:2'])).not.toBe(key);
  expect(
    scoringKey({ ...user, weatherProviderId: 'apple' }, ['a:1', 'b:2']),
  ).not.toBe(key);
  expect(
    scoringKey(
      applyPatch(user, { planning: { window: 'daylight' } } as never),
      ['a:1', 'b:2'],
    ),
  ).not.toBe(key);
});
