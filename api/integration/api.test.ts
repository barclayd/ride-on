import assert from 'node:assert/strict';
import { HttpResponse } from 'msw/http';
import { z } from 'zod';
import windProfile from '../../evaluation/sunshine-profile-v4.json' with {
  type: 'json',
};
import { integration } from './api-helpers.ts';
import { first, recommendMetOffice as recommend, upload } from './client.ts';
import { hourlyForecast, MET_OFFICE_HOURLY, metOffice } from './fixtures.ts';
import { ALICE_TOKEN, FIXED_NOW, RIDE_DATE, WEATHER_KEY } from './harness.ts';

for (const invalidUnit of [false, true])
  integration(
    `Global Spot rain descriptions work without sunshine and stay cacheable with invalid symbol units: ${invalidUnit}`,
    async (h) => {
      h.use(
        metOffice(({ request }) => {
          const body = hourlyForecast(request, {
            values: () => ({
              significantWeatherCode: 9,
              probOfPrecipitation: 40,
            }),
          });
          if (invalidUnit)
            first(body.parameters).significantWeatherCode.unit.symbol.type =
              'invalid';
          return HttpResponse.json(body);
        }),
      );
      const route = await upload(h);
      const options = { preferences: { weights: { sunshine: 0 } } };
      const result = await recommend(h, [route.id], options);
      const best = first(result.rankings).best;
      const summary = invalidUnit ? 'possible' : 'light_showers';
      assert.equal(best.conditions.precipitationSummary, summary);
      assert.equal(best.conditions.skyConditionDistanceFractions, null);
      for (const hour of best.rideHours)
        if (hour.conditions)
          assert.equal(hour.conditions.precipitationSummary, summary);
      const calls = h.requests.length;
      assert.equal(calls, result.weather.locations.length);
      await h.restart();
      const repeat = await recommend(h, [route.id], options);
      assert.deepEqual(repeat.rankings, result.rankings);
      assert.equal(h.requests.length, calls);
      assert.equal(repeat.weather.cache.misses, 0);
    },
  );

integration(
  'personal crosswind sensitivity reverses the sunshine trade-off across Worker restart without refetching weather',
  async (h) => {
    h.use(
      metOffice(({ request }) => {
        const longitude = Number(
          new URL(request.url).searchParams.get('longitude'),
        );
        const calm = longitude > 0.5;
        return HttpResponse.json(
          hourlyForecast(request, {
            values: () => ({
              screenTemperature: calm ? 17 : 14,
              significantWeatherCode: calm ? 8 : 1,
              windSpeed10m: ((calm ? 3 : 8) * 1.609344) / 3.6,
              max10mWindGust: (8 * 1.609344) / 3.6,
              windDirectionFrom10m: longitude === 0 ? 180 : 90,
            }),
          }),
        );
      }),
    );
    const cross = await upload(h, 'Sunny crosswind', -1);
    const tail = await upload(h, 'Sunny tailwind', 0);
    const calm = await upload(h, 'Overcast calm', 1);
    const ids = [cross.id, tail.id, calm.id];
    const preferences = windProfile.request.preferences;
    const result = await recommend(h, ids, { preferences });
    assert.deepEqual(
      result.rankings.map((r) => r.routeId),
      [tail.id, calm.id, cross.id],
    );
    assert.equal(result.minimumStandardsStatus, 'not_configured');
    assert.equal(
      result.rankings.find((r) => r.routeId === cross.id)?.best.conditions
        .assistedDistanceFraction,
      0,
    );
    assert.equal(
      first(result.rankings).best.conditions.assistedDistanceFraction,
      1,
    );
    const calls = h.requests.length;
    await h.restart();
    const tolerant = await recommend(h, ids, {
      preferences: {
        ...preferences,
        wind: { ...preferences.wind, crosswindSensitivity: 1 },
      },
    });
    assert.deepEqual(
      tolerant.rankings.map((r) => r.routeId),
      [tail.id, cross.id, calm.id],
    );
    assert.equal(h.requests.length, calls);
    assert.equal(tolerant.weather.cache.misses, 0);
    for (const value of [-1, 11, 'high']) {
      const invalid = await h.send('/recommendations', {
        body: JSON.stringify({
          routeIds: ids,
          date: RIDE_DATE,
          preferences: { wind: { crosswindSensitivity: value } },
        }),
      });
      assert.equal(invalid.status, 400);
    }
    assert.equal(h.requests.length, calls);
  },
);

integration(
  'sunshine-aware ranking can favour a cooler sunny ride and reverses with personal weights',
  async (h) => {
    h.use(
      metOffice(({ request }) => {
        const sunny =
          Number(new URL(request.url).searchParams.get('longitude')) < 0;
        return HttpResponse.json(
          hourlyForecast(request, {
            values: () => ({
              screenTemperature: sunny ? 14 : 17,
              significantWeatherCode: sunny ? 3 : 8,
            }),
          }),
        );
      }),
    );
    const sunny = await upload(h, 'Cool sunny intervals', -1);
    const overcast = await upload(h, 'Warm overcast', 1);
    const ids = [sunny.id, overcast.id];
    const result = await recommend(h, ids, {
      preferences: {
        weights: { temperature: 0.15, wind: 0.2, dryness: 0.2, sunshine: 0.45 },
      },
    });
    assert.equal(result.recommendedRouteId, sunny.id);
    assert.equal(
      first(result.rankings).best.conditions.skyConditionDistanceFractions
        ?.sunnyIntervals,
      1,
    );
    const calls = h.requests.length;
    const warmer = await recommend(h, ids, {
      preferences: {
        weights: { temperature: 0.99, wind: 0, dryness: 0, sunshine: 0.01 },
      },
    });
    assert.equal(warmer.recommendedRouteId, overcast.id);
    assert.equal(h.requests.length, calls);
  },
);

integration(
  'an unknown weather symbol cannot turn into a sunny recommendation',
  async (h) => {
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, {
            values: () => ({ significantWeatherCode: 99 }),
          }),
        ),
      ),
    );
    const route = await upload(h);
    const result = await recommend(h, [route.id], {
      preferences: { weights: { sunshine: 0.45 } },
    });
    assert.equal(result.recommendedRouteId, route.id);
    assert.equal(first(result.rankings).departuresUnknown, 0);
    assert.equal(
      first(result.rankings).best.conditions.skyConditionDistanceFractions,
      null,
    );
    assert.ok(
      first(result.rankings).best.drawbacks.some((d) =>
        d.startsWith('Sunshine details are incomplete'),
      ),
    );
  },
);

integration(
  'GPX → migrated D1 → Met Office HTTP → recommendation survives a Worker restart',
  async (h) => {
    h.use(metOffice());
    const route = await upload(h, 'River &amp; Ridge');
    assert.equal(route.name, 'River & Ridge');
    assert.equal(route.ascentM, null);
    assert.ok(route.warnings.includes('MISSING_ELEVATION'));
    await h.restart();
    const geometry = await h.send(`/routes/${route.id}/geometry`);
    assert.equal(geometry.status, 200);
    assert.partialDeepStrictEqual(await geometry.json(), {
      routeId: route.id,
      version: 1,
      geometry: { encoding: 'polyline6' },
    });
    const listed = await h.send('/routes');
    assert.deepEqual(
      z
        .object({ routes: z.array(z.object({ id: z.uuid() })) })
        .parse(await listed.json())
        .routes.map((item) => item.id),
      [route.id],
    );
    const result = await recommend(h, [route.id]);
    const ride = first(result.rankings);
    assert.equal(result.recommendedRouteId, route.id);
    assert.deepEqual(result.riding, {
      averageSpeedKph: 20,
      departureStepMinutes: 30,
      window: 'daylight',
    });
    assert.ok(ride.best.score > 99 && ride.best.score <= 100);
    assert.equal(ride.departuresUnknown, 0);
    assert.ok(
      Date.parse(ride.best.departureAt) >= Date.parse(ride.daylight.start),
    );
    assert.ok(Date.parse(ride.best.finishAt) <= Date.parse(ride.daylight.end));
    assert.ok(
      Math.abs(
        Date.parse(ride.best.finishAt) -
          Date.parse(ride.best.departureAt) -
          (route.distanceM / 20) * 3600,
      ) <
        10 ** -0 / 2,
    );
    assert.equal(ride.best.rideHours.length, 3);
    assert.deepEqual(result.weather.selectedSource, {
      providerId: 'met-office',
      productId: 'global-spot-hourly',
    });
    const provenance = first(result.weather.locations).provenance;
    assert.ok(provenance);
    assert.equal(provenance.forecastRunAt, FIXED_NOW);
    assert.ok(
      provenance.attribution.some(
        (item) => item.text === 'Powered by Met Office data',
      ),
    );
    assert.equal(h.requests.length, 6);
    for (const request of h.requests) {
      const url = new URL(request.url);
      assert.equal(`${url.origin}${url.pathname}`, MET_OFFICE_HOURLY);
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.get('apikey'), WEATHER_KEY);
      assert.equal(request.headers.has('Authorization'), false);
      assert.ok(!request.url.includes(WEATHER_KEY));
      assert.equal(url.searchParams.get('excludeParameterMetadata'), 'false');
    }
    const json = JSON.stringify(result);
    assert.ok(!json.includes(WEATHER_KEY));
    assert.ok(!json.includes(ALICE_TOKEN));
  },
);

integration(
  'changed rider preferences reverse the ranking without another weather fetch, including after restart',
  async (h) => {
    h.use(
      metOffice(({ request }) => {
        const dry =
          Number(new URL(request.url).searchParams.get('longitude')) < -0.5;
        return HttpResponse.json(
          hourlyForecast(request, {
            values: () => ({
              screenTemperature: dry ? 13 : 18,
              probOfPrecipitation: dry ? 0 : 60,
              precipitationRate: dry ? 0 : 0.8,
            }),
          }),
        );
      }),
    );
    const dry = await upload(h, 'Cool and dry', -1);
    const warm = await upload(h, 'Warm and wet', -0.1);
    const ids = [dry.id, warm.id];
    const original = await recommend(h, ids);
    assert.equal(original.recommendedRouteId, dry.id);
    const upstreamCalls = h.requests.length;
    assert.deepEqual(original.weather.cache, { hits: 0, misses: 12 });
    await h.restart();
    const differentRider = await recommend(h, ids, {
      preferences: { weights: { temperature: 1, wind: 0, dryness: 0 } },
    });
    assert.equal(differentRider.recommendedRouteId, warm.id);
    assert.deepEqual(differentRider.weather.cache, { hits: 12, misses: 0 });
    assert.equal(h.requests.length, upstreamCalls);
    // Personal minimums are separate from scoring weights.
    const minimum = await recommend(h, ids, {
      preferences: {
        minimumStandards: { minimumTemperature: { kind: 'fixed', valueC: 14 } },
      },
    });
    assert.equal(minimum.recommendedRouteId, warm.id);
    assert.equal(minimum.minimumStandardsStatus, 'match_found');
    assert.equal(h.requests.length, upstreamCalls);
  },
);

integration(
  'hourly weather changes the chosen departure and is matched to the full ride',
  async (h) => {
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, {
            values: (hour) => ({
              screenTemperature: hour < 12 ? 6 : 18,
              probOfPrecipitation: hour < 10 || hour >= 15 ? 80 : 0,
            }),
          }),
        ),
      ),
    );
    const route = await upload(h);
    const result = await recommend(h, [route.id]);
    const best = first(result.rankings).best;
    // 11:30 now interpolates to 12°C; fully warm conditions start at noon.
    assert.equal(best.departureAt, '2026-10-10T12:00:00.000Z');
    assert.deepEqual(best.conditions.temperatureC, {
      minimum: 18,
      maximum: 18,
    });
    assert.equal(best.conditions.maximumPrecipitationProbability, 0);
    assert.equal(
      best.rideHours.every(
        (hour) =>
          !hour.conditions ||
          hour.conditions.maximumPrecipitationProbability === 0,
      ),
      true,
    );
    const faster = await recommend(h, [route.id], {
      riding: { averageSpeedKph: 25 },
    });
    assert.ok(
      Math.abs(
        first(faster.rankings).estimatedDurationMinutes -
          (route.distanceM / 25) * 0.06,
      ) <
        10 ** -1 / 2,
    );
    assert.deepEqual(faster.weather.cache, { hits: 6, misses: 0 });
  },
);

integration(
  'the same wind assists opposite route directions differently without refetching identical locations',
  async (h) => {
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, {
            values: () => ({
              windSpeed10m: 8,
              windDirectionFrom10m: 180,
              max10mWindGust: 8,
            }),
          }),
        ),
      ),
    );
    const north = await upload(h, 'Northbound');
    const south = await upload(h, 'Southbound', -1, true);
    const result = await recommend(h, [south.id, north.id]);
    assert.equal(result.recommendedRouteId, north.id);
    assert.equal(
      first(result.rankings).best.conditions.assistedDistanceFraction,
      1,
    );
    assert.equal(
      result.rankings[1]?.best.conditions.assistedDistanceFraction,
      0,
    );
    // Start/end coordinates overlap even though reversed intermediate samples differ.
    assert.ok(h.requests.length < result.weather.cache.misses);
  },
);

integration(
  'all routes below standards still return a best ride and concrete breach evidence',
  async (h) => {
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, {
            values: () => ({ screenTemperature: 13, probOfPrecipitation: 40 }),
          }),
        ),
      ),
    );
    const route = await upload(h);
    const result = await recommend(h, [route.id], {
      preferences: {
        minimumStandards: {
          minimumTemperature: { kind: 'fixed', valueC: 16 },
          maximumPrecipitationProbability: 0.2,
        },
      },
    });
    assert.equal(result.recommendedRouteId, route.id);
    assert.equal(result.minimumStandardsStatus, 'none_meet');
    assert.ok(
      result.message.includes('No evaluated route and departure meets'),
    );
    const failures = first(result.rankings).best.standards.failures;
    assert.deepEqual(
      failures.map((item) => item.standard),
      ['minimumTemperatureC', 'maximumPrecipitationProbability'],
    );
    assert.equal(first(failures).actual, 13);
    assert.ok(
      Math.abs(first(failures).affectedDistanceKm - route.distanceM / 1000) <
        10 ** -1 / 2,
    );
    assert.ok(first(failures).sections.length > 1);
    assert.equal(
      first(result.rankings).best.conditions.maximumPrecipitationProbability,
      0.4,
    );
  },
);

integration(
  'an unspecified monthly minimum is unknown and an explicit fallback resolves it without refetching',
  async (h) => {
    h.use(metOffice());
    const route = await upload(h);
    const policy = { kind: 'monthly', valuesC: { '1': 0, '6': 16 } };
    const unknown = await recommend(h, [route.id], {
      preferences: { minimumStandards: { minimumTemperature: policy } },
    });
    assert.equal(unknown.minimumStandardsStatus, 'unknown');
    assert.deepEqual(unknown.resolvedMinimumTemperature, {
      valueC: null,
      resolved: false,
      origin: 'unresolved-month:10',
    });
    const resolved = await recommend(h, [route.id], {
      preferences: {
        minimumStandards: { minimumTemperature: { ...policy, fallbackC: 12 } },
      },
    });
    assert.equal(resolved.minimumStandardsStatus, 'match_found');
    assert.equal(resolved.resolvedMinimumTemperature.valueC, 12);
    assert.equal(resolved.weather.cache.misses, 0);
  },
);

integration(
  'a missing field at a later route location leaves that route unknown, never dry or calm',
  async (h) => {
    h.use(
      metOffice(({ request }) => {
        const url = new URL(request.url);
        const forecast = hourlyForecast(request, {
          values: () => ({ probOfPrecipitation: 40 }),
        });
        if (
          Number(url.searchParams.get('longitude')) < -0.5 &&
          Number(url.searchParams.get('latitude')) > 51.49
        ) {
          for (const feature of forecast.features)
            for (const row of feature.properties.timeSeries)
              Reflect.deleteProperty(row, 'probOfPrecipitation');
        }
        return HttpResponse.json(forecast);
      }),
    );
    const missing = await upload(h, 'Missing location', -1);
    const known = await upload(h, 'Known wet ride', -0.1);
    const result = await recommend(h, [missing.id, known.id], {
      preferences: {
        minimumStandards: { maximumPrecipitationProbability: 0.2 },
      },
    });
    assert.equal(result.recommendedRouteId, known.id);
    assert.equal(result.minimumStandardsStatus, 'unknown');
    assert.equal(first(result.rankings).best.standards.status, 'below');
    assert.equal(first(result.unranked).routeId, missing.id);
    assert.ok(
      first(result.unranked).issues.includes('missing-weather-at-arrival'),
    );
  },
);

integration(
  'a limited forecast horizon keeps covered departures and discloses the unknown alternatives',
  async (h) => {
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, { firstHour: 10, lastHour: 14 }),
        ),
      ),
    );
    const route = await upload(h);
    const result = await recommend(h, [route.id], {
      preferences: {
        minimumStandards: { minimumTemperature: { kind: 'fixed', valueC: 20 } },
      },
    });
    assert.equal(result.minimumStandardsStatus, 'unknown');
    const ride = first(result.rankings);
    assert.ok(ride.departuresAssessed > 0);
    assert.ok(ride.departuresUnknown > 0);
    assert.ok(
      Date.parse(ride.best.departureAt) >= Date.parse('2026-10-10T09:30:00Z'),
    );
    assert.ok(
      Date.parse(ride.best.finishAt) < Date.parse('2026-10-10T14:00:00Z'),
    );
    assert.ok(
      ride.warnings.join(' ').includes('Some departures could not be assessed'),
    );
  },
);
