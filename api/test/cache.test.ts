import { expect, test } from 'bun:test';
import { requiredWeather } from '../src/recommendations/engine.ts';
import {
  cachedForecastSchema,
  withForecastCache,
} from '../src/weather/cache.ts';
import type {
  ForecastProvider,
  ForecastRequest,
} from '../src/weather/contracts.ts';
import { weatherDescriptors } from '../src/weather/descriptors.ts';
import { forecastsFor, makeRoute, now, present } from './fixtures/rides.ts';

test('only sunshine gaps are cacheable; missing essential values, rows and failures remain retryable', async () => {
  const route = await makeRoute();
  const result = present(
    forecastsFor(
      [route],
      (quantity) => (quantity === 'sky-condition' ? null : 1),
      [...requiredWeather, weatherDescriptors.skyCondition],
    )[0],
  );
  if (result.status === 'unavailable') throw new Error('Expected forecast');
  const partial = {
    ...result,
    status: 'partial',
    issues: [{ code: 'missing-data', message: 'Unknown sky symbol' }],
  };
  const core = present(result.series[0]);
  expect(cachedForecastSchema.safeParse(partial).success).toBe(true);
  for (const samples of [
    [],
    core.samples.map((s, i) => (i === 12 ? { ...s, value: null } : s)),
    core.samples.filter((_, i) => i !== 12),
  ]) {
    expect(
      cachedForecastSchema.safeParse({
        ...partial,
        series: partial.series.map((s, i) => (i === 0 ? { ...s, samples } : s)),
      }).success,
    ).toBe(false);
  }
  for (const code of ['stale-data', 'invalid-response', 'upstream-unavailable'])
    expect(
      cachedForecastSchema.safeParse({
        ...partial,
        issues: [{ code, message: 'Retryable' }],
      }).success,
    ).toBe(false);
});

test('cache reuses equivalent locations with new IDs, expires by retrieval and model age, and ignores corruption', async () => {
  const route = await makeRoute();
  const values = new Map<string, string>();
  let calls = 0;
  let current = now.getTime();
  const provider: ForecastProvider = {
    source: { providerId: 'fixture', productId: 'hourly', adapterVersion: '1' },
    getCapabilities: async () => ({
      available: [],
      maxLocationsPerUpstreamRequest: 1,
    }),
    getForecast: async (request) => {
      calls++;
      return forecastsFor([route])
        .slice(0, 1)
        .map((result) =>
          result.status === 'unavailable'
            ? result
            : {
                ...result,
                provenance: {
                  ...result.provenance,
                  retrievedAt: new Date(current).toISOString(),
                },
                location: {
                  ...result.location,
                  requested: present(request.locations[0]),
                },
              },
        );
    },
  };
  const cached = withForecastCache(
    provider,
    {
      get: async (key) => values.get(key) ?? null,
      put: async (key, value) => {
        values.set(key, value);
      },
    },
    { now: () => new Date(current) },
  );
  const request: ForecastRequest = {
    locations: [present(route.weatherLocations[0])],
    range: { start: '2026-10-10T07:00:00Z', end: '2026-10-10T17:00:00Z' },
    required: requiredWeather,
    maxTimeStepSeconds: 3600,
    maxAgeSeconds: 21600,
    maxLocationDistanceM: 10000,
  };
  const signal = new AbortController().signal;
  await cached.getForecast(request, signal);
  await cached.getForecast(request, signal);
  expect(calls).toBe(1);
  const renamed = await cached.getForecast(
    {
      ...request,
      locations: [{ ...present(request.locations[0]), id: 'renamed' }],
    },
    signal,
  );
  expect(calls).toBe(1);
  expect(
    renamed[0]?.status !== 'unavailable' && renamed[0]?.location.requested.id,
  ).toBe('renamed');
  current += 1_201_000;
  await cached.getForecast(request, signal);
  expect(calls).toBe(2);
  for (const key of values.keys()) values.set(key, '{broken');
  await cached.getForecast(request, signal);
  expect(calls).toBe(3);
  current = now.getTime() + 21601_000;
  await cached.getForecast(request, signal);
  expect(calls).toBe(4);
  await cached.getForecast(request, signal);
  expect(calls).toBe(5);
});

test('aligned cache entries preserve native intervals, missing sunshine and old snapshots', async () => {
  const route = await makeRoute();
  const required = [...requiredWeather, weatherDescriptors.skyCondition];
  const result = present(
    forecastsFor(
      [route],
      (quantity) => (quantity === 'sky-condition' ? null : 1),
      required,
    )[0],
  );
  if (result.status === 'unavailable') throw new Error('Expected forecast');
  const aligned = {
    ...result,
    status: 'partial' as const,
    issues: [{ code: 'missing-data' as const, message: 'Unknown sky symbol' }],
    series: result.series.map((field) => ({
      ...field,
      samples: field.samples.map((sample, i, samples) =>
        sample.time.kind === 'instant'
          ? sample
          : {
              ...sample,
              time: {
                ...sample.time,
                range: {
                  start: sample.validAt,
                  end: samples[i + 1]?.validAt ?? '2026-10-11T00:45:00.000Z',
                },
              },
            },
      ),
    })),
  };
  let stored: string | null = null;
  let calls = 0;
  let response: typeof result = aligned;
  const provider = withForecastCache(
    {
      source: result.provenance.source,
      getCapabilities: async () => ({
        available: [],
        maxLocationsPerUpstreamRequest: 1,
      }),
      getForecast: async () => {
        calls++;
        return [response];
      },
    },
    {
      get: async () => stored,
      put: async (_, value) => {
        stored = value;
      },
    },
    { now: () => now },
  );
  const read = () =>
    provider.getForecast(
      {
        locations: [result.location.requested],
        range: { start: '2026-10-10T07:00:00Z', end: '2026-10-10T17:00:00Z' },
        required,
        maxTimeStepSeconds: 3600,
        maxAgeSeconds: 21600,
        maxLocationDistanceM: 10000,
      },
      new AbortController().signal,
    );
  await read();
  const encoded = String(stored);
  expect(JSON.parse(encoded).format).toBe('aligned-v1');
  expect(encoded.length).toBeLessThan(JSON.stringify(aligned).length / 2);
  expect(await read()).toEqual([aligned]);
  stored = JSON.stringify(aligned);
  expect(await read()).toEqual([aligned]);
  expect(calls).toBe(1);

  for (const corrupt of ['short', 'invalid-time', 'missing-temperature']) {
    const bad = JSON.parse(encoded);
    if (corrupt === 'short') bad.series[0].values.pop();
    else if (corrupt === 'invalid-time') bad.times[5] = 'invalid';
    else bad.series[0].values[5] = null;
    stored = JSON.stringify(bad);
    const before = calls;
    expect(await read()).toEqual([aligned]);
    expect(calls).toBe(before + 1);
  }

  // The original fixture has centred probability periods and trailing gusts.
  stored = null;
  response = result;
  await read();
  expect(JSON.parse(String(stored)).format).toBeUndefined();
  expect(await read()).toEqual([result]);
  expect(calls).toBe(5);
});
