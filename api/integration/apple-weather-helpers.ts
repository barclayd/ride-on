import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportPKCS8, generateKeyPair, jwtVerify } from 'jose';
import { HttpResponse, http } from 'msw/http';
import { z } from 'zod';
import { userSchema } from '../src/users/model.ts';
import {
  APPLE_NOW,
  appleWeatherFixture,
} from '../test/fixtures/apple-weather.ts';
import { createHarness, type Harness } from './harness.ts';

export const keys = await generateKeyPair('ES256', { extractable: true });
const privateKey = await exportPKCS8(keys.privateKey);
const config = JSON.stringify({
  teamId: 'TESTTEAM01',
  keyId: 'TESTKEY001',
  serviceId: 'cc.ride-on.synthetic-weather',
  privateKey,
});
export type Fixture = ReturnType<typeof appleWeatherFixture>;
export const apple = (change?: (data: Fixture) => void, now = APPLE_NOW) =>
  http.get(
    'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
    async ({ request, params }) => {
      assert.equal(
        new URL(request.url).searchParams.get('dataSets'),
        'forecastHourly',
      );
      const token = request.headers.get('Authorization')?.slice(7);
      assert.ok(token);
      const verified = await jwtVerify(token, keys.publicKey, {
        issuer: 'TESTTEAM01',
        subject: 'cc.ride-on.synthetic-weather',
        currentDate: new Date(now),
        algorithms: ['ES256'],
      });
      assert.equal(
        verified.protectedHeader.id,
        'TESTTEAM01.cc.ride-on.synthetic-weather',
      );
      assert.equal(verified.protectedHeader.kid, 'TESTKEY001');
      const data = appleWeatherFixture({
        latitude: Number(params.latitude),
        longitude: Number(params.longitude),
        now,
      });
      change?.(data);
      return HttpResponse.json(data);
    },
  );
export const integration = (name: string, run: (h: Harness) => Promise<void>) =>
  test(name, { timeout: 20000 }, async () => {
    const h = await createHarness({ APPLE_WEATHER_CONFIG_JSON: config });
    try {
      await run(h);
    } finally {
      await h.dispose();
      assert.deepEqual(h.unexpected, []);
      assert.deepEqual(h.handlerErrors, []);
    }
  });
export const readUser = async (r: { json: () => Promise<unknown> }) =>
  z.object({ user: userSchema.strip() }).parse(await r.json()).user;
export const createUser = async (
  h: Harness,
  settings: Record<string, unknown> = {},
  token?: string,
) => {
  const r = await h.send('/users', {
    token,
    body: JSON.stringify({ displayName: 'Rider', settings }),
  });
  assert.equal(r.status, 201);
  return readUser(r);
};

export const roadWeather = (change?: (data: Fixture) => void) =>
  http.get(
    'https://weatherkit.apple.com/api/v1/weather/en/:latitude/:longitude',
    ({ request, params }) => {
      const query = new URL(request.url).searchParams;
      const start = query.get('hourlyStart');
      const end = query.get('hourlyEnd');
      assert.ok(start && end);
      const hours = (Date.parse(end) - Date.parse(start)) / 3600000;
      assert.ok(hours > 0 && hours <= 240);
      const data = appleWeatherFixture({
        latitude: Number(params.latitude),
        longitude: Number(params.longitude),
        start,
        hours,
      });
      for (const hour of data.forecastHourly.hours) {
        const rain = hour.forecastStart === '2026-10-10T08:00:00.000Z';
        Object.assign(hour, {
          temperature: 25,
          temperatureDewPoint: 9,
          humidity: 0.35,
          windSpeed: 24,
          precipitationAmount: rain ? 0.35 : 0,
          precipitationType: rain ? 'rain' : 'clear',
          conditionCode: rain ? 'Rain' : 'Clear',
        });
      }
      change?.(data);
      return HttpResponse.json(data);
    },
  );
