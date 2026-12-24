import { expect, test } from 'bun:test';
import { requiredWeather } from '../src/recommendations/engine.ts';
import { createComparisonCache } from '../src/recommendations/prepared-weather.ts';
import {
  ensembleDescriptors,
  weatherDescriptors,
} from '../src/weather/descriptors.ts';
import { forecastsFor, makeRoute, present } from './fixtures/rides.ts';

test('reused forecasts stay isolated by snapshot, descriptors and comparison', async () => {
  const route = await makeRoute();
  const snapshot = present(forecastsFor([route])[0]);
  if (snapshot.status === 'unavailable') throw new Error('Expected forecast');
  const cache = createComparisonCache();
  const prepare = cache.prepare(requiredWeather);
  const weather = prepare(snapshot);
  expect(cache.prepare([...requiredWeather])(snapshot)).toBe(weather);
  expect(createComparisonCache().prepare(requiredWeather)(snapshot)).not.toBe(
    weather,
  );
  const at = Date.parse('2026-10-10T08:30:00Z');
  expect(weather.speed(at)).toBe(4);
  const ensemble = [ensembleDescriptors.windSpeed];
  expect(cache.prepare(ensemble)(snapshot).speed(at)).toBeNull();
  expect(prepare(snapshot).speed(at)).toBe(4);
  const available = cache.coverage(snapshot, requiredWeather);
  expect(available.length).toBeGreaterThan(0);
  expect(cache.coverage(snapshot, requiredWeather)).toBe(available);
  expect(cache.coverage(snapshot, ensemble)).toEqual([]);
  expect(
    cache.coverage(snapshot, [
      ...requiredWeather,
      weatherDescriptors.skyCondition,
    ]),
  ).toEqual(available);
  const stale = {
    ...snapshot,
    status: 'partial' as const,
    issues: [{ code: 'stale-data' as const, message: 'Too old for today' }],
  };
  expect(cache.coverage(stale, requiredWeather)).toEqual([]);
  expect(cache.coverage(snapshot, requiredWeather)).toEqual(available);
  expect(prepare(stale)).not.toBe(prepare(snapshot));
});

test('reusing local hours distinguishes time zones and both sides of a clock change', () => {
  const { localHour } = createComparisonCache();
  const before = Date.parse('2026-03-29T00:30:00Z');
  const after = before + 3_600_000;
  expect(localHour(before, 'Europe/London')).toBe(0.5);
  expect(localHour(after, 'Europe/London')).toBe(2.5);
  expect(localHour(after, 'UTC')).toBe(1.5);
  expect(localHour(after, 'Europe/London')).toBe(2.5);
});
