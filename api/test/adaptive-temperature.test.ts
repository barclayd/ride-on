import { expect, test } from 'bun:test';
import {
  coolingLoss,
  recentTemperature,
  type TemperatureHistory,
} from '../src/recommendations/adaptive-temperature.ts';
import {
  recommendRides,
  requiredWeatherFor,
} from '../src/recommendations/engine.ts';
import {
  createScoreReplay,
  replayScore,
} from '../src/recommendations/replay.ts';
import { prepareHistory } from '../src/rides/overlap.ts';
import { skyConditions } from '../src/weather/conditions.ts';
import { daytimeHistoryWindow } from '../src/weather/temperature-history.ts';
import {
  forecastsFor,
  inputFor,
  makeRoute,
  now,
  present,
} from './fixtures/rides.ts';

const climate = [8, 8, 11, 15, 18, 21, 24, 23, 20, 15, 11, 8];
test('the same cold spell is accepted faster in winter and when the local season is cooling', () => {
  const days = [...Array(7).fill(8), ...Array(7).fill(16)];
  const month = (m: string) =>
    present(recentTemperature(days, climate, `2026-${m}-15`) ?? undefined);
  expect(month('01').recentC).toBeLessThan(month('11').recentC);
  expect(month('11').recentC).toBeLessThan(10);
  expect(month('10').normalMaximumC).toBe(month('04').normalMaximumC);
  expect(month('10').recentC).toBeLessThan(month('04').recentC);
  expect(month('04').recentC).toBeLessThan(month('07').recentC);
  expect(month('07').recentC).toBe(12);
  expect(
    recentTemperature(Array(13).fill(16), climate, '2026-10-15'),
  ).toBeNull();
  expect(
    recentTemperature(Array(14).fill(8), climate, '2026-04-15')?.recentC,
  ).toBe(8);
});

test('only completed local days count, across DST and non-integral offsets', () => {
  const autumn = daytimeHistoryWindow(
    new Date('2026-10-26T00:30Z'),
    'Europe/London',
  );
  expect(autumn.days).toHaveLength(14);
  expect(autumn.days[0]?.start).toBe(Date.parse('2026-10-25T09:00Z'));
  expect(autumn.days[1]?.start).toBe(Date.parse('2026-10-24T08:00Z'));
  expect(autumn.days.at(-1)?.date).toBe('2026-10-12');
  const local = daytimeHistoryWindow(
    new Date('2026-12-31T22:30Z'),
    'Asia/Kathmandu',
  );
  expect(local.days[0]?.start).toBe(Date.parse('2026-12-31T04:00Z'));
  expect(local.midnight).toBe(Date.parse('2027-01-01T18:15Z'));
});

const evaluate = async (
  airC: number,
  recentC: number | null,
  opts: {
    intervals?: boolean;
    off?: boolean;
    zero?: boolean;
    high?: boolean;
    minimum?: number;
  } = {},
) => {
  const route = await makeRoute();
  const routes = [route];
  const input = inputFor(routes, {
    preferences: {
      temperature: {
        comfortMinC: 16,
        comfortMaxC: 32,
        seasonalTolerance: opts.off ? 'none' : 'cooler-winters',
        coldSensitivity: opts.high ? 'high' : 'standard',
      },
      weights: {
        temperature: opts.zero ? 0 : 0.15,
        wind: 0.4,
        dryness: 0.2,
        sunshine: 0.25,
        clearSkies: 0,
      },
      minimumStandards:
        opts.minimum === undefined
          ? {}
          : { minimumTemperature: { kind: 'fixed', valueC: opts.minimum } },
    },
  });
  const forecasts = forecastsFor(
    routes,
    (q) =>
      q === 'air-temperature'
        ? airC
        : q === 'sky-condition'
          ? opts.intervals
            ? skyConditions.sunnyIntervals
            : skyConditions.sunny
          : 0,
    requiredWeatherFor(input),
  );
  const evidence: TemperatureHistory = {
    status: 'complete',
    recentC: recentC ?? 0,
    fromDate: '2026-09-25',
    throughDate: '2026-10-08',
    retrievedAt: now.toISOString(),
    refreshAt: '2026-10-09T13:00:00.000Z',
    memoryDays: 9,
    seasonalTrendC: -7,
    normalMaximumC: 16,
  };
  const history = prepareHistory(
    routes,
    input.preferences.recentRides,
    null,
    now.toISOString(),
    now.toISOString(),
  );
  const recent = recentC === null ? undefined : { [route.id]: evidence };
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
    recent,
  );
  const best = present(result.rankings[0]?.best ?? undefined);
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
    recent,
  );
  expect(
    replayScore(JSON.parse(JSON.stringify(replay))).rankings[0]?.best,
  ).toEqual(best);
  return best;
};

test('sun versus warmth switches with recent experience while hard limits stay independent', async () => {
  const warm = await evaluate(12, 19);
  const cold = await evaluate(12, 8);
  const intervals = await evaluate(16, 19, { intervals: true });
  expect(warm.score).toBeLessThan(intervals.score);
  expect(intervals.score).toBe(
    (await evaluate(16, 8, { intervals: true })).score,
  );
  expect(cold.score).toBeGreaterThan(intervals.score);
  expect(cold.score - intervals.score).toBeLessThan(2);
  expect(warm.temperatureAssessment.adaptation?.reason).toBe('cooler');
  expect(cold.temperatureAssessment.adaptation?.reason).toBe('warmer');
  expect(
    warm.temperatureAssessment.adaptation?.appliedPenaltyPoints,
  ).toBeCloseTo(cold.score - warm.score, 2);
  expect((await evaluate(12, 8, { minimum: 13 })).standards.status).toBe(
    'below',
  );
  expect(warm.conditions).toEqual(cold.conditions);
});

test('an eight-degree drop within the ideal band costs at most three points and never earns a warming bonus', async () => {
  const cool = await evaluate(20, 28);
  expect(cool.score).toBe(97);
  expect(cool.pointsLost.temperature).toBe(3);
  expect(cool.temperatureAssessment.adaptation?.appliedPenaltyPoints).toBe(3);
  expect((await evaluate(20, 20)).score).toBe(100);
  expect((await evaluate(20, 12)).score).toBe(100);
  expect(coolingLoss(16, 40, 16, 32, 1)).toBe(0.03);
  expect((await evaluate(40, 50)).score).toBe((await evaluate(40, null)).score);
});
test('missing history keeps seasonal comfort, disabled and zero-weight profiles ignore history and high does not stack', async () => {
  const missing = await evaluate(12, null);
  expect(missing.temperatureAssessment.adaptation?.status).toBe('unavailable');
  expect(missing.score).toBe((await evaluate(12, 12)).score);
  for (const opts of [{ zero: true }, { off: true }]) {
    const best = await evaluate(12, 28, opts);
    expect(best.score).toBe((await evaluate(12, null, opts)).score);
    expect(best.temperatureAssessment.adaptation).toBeUndefined();
  }
  expect((await evaluate(8, 19, { high: true })).score).toBe(
    (await evaluate(8, null, { high: true })).score,
  );
});
