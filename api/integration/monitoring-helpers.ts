import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import type { DeviceAlerts } from '../src/monitoring/device-alerts.ts';
import type { Alerts } from '../src/tracking/alerts.ts';
import type { Snapshot } from '../src/tracking/model.ts';
import { first, upload } from './client.ts';
import { metOffice } from './fixtures.ts';
import { createHarness, FIXED_NOW, type Harness } from './harness.ts';

const key = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;
export const config = JSON.stringify({
  sandbox: { teamId: 'AAAAAAAAAA', keyId: 'BBBBBBBBBB', privateKey: key },
});
export const json = async <T>(response: { json(): Promise<unknown> }) =>
  (await response.json()) as T;
export type Ride = {
  id: string;
  baseline: Snapshot;
  latestAssessment: Snapshot;
  departureAt: string;
};
export const run = (name: string, fn: (h: Harness) => Promise<void>) =>
  test(name, { timeout: 60_000 }, async () => {
    const h = await createHarness();
    try {
      await fn(h);
    } finally {
      await h.dispose();
      assert.deepEqual(h.unexpected, []);
      assert.deepEqual(h.handlerErrors, []);
    }
  });
export const monitor = async (h: Harness, plan: string) => {
  const response = await h.send('/__test/monitor', {
    body: JSON.stringify({ ownerId: 'alice', planId: plan }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { result: 'ack' });
};
export const seed = async (
  h: Harness,
  pauseUntil?: string | null,
  monitorInitially = true,
  alerts?: Alerts,
) => {
  h.use(metOffice());
  assert.equal(
    (
      await h.send('/users', {
        body: JSON.stringify({
          displayName: 'Test',
          settings: {
            weather: { mode: 'strict', providerId: 'met-office' },
            forecast: {
              representation: 'deterministic',
              freshnessBasis: 'model-run',
            },
          },
        }),
      })
    ).status,
    201,
  );
  if (pauseUntil !== undefined)
    assert.equal(
      (
        await h.send('/users/me/pause', {
          method: 'PUT',
          body: JSON.stringify({ until: pauseUntil }),
        })
      ).status,
      200,
    );
  const route = await upload(h);
  const rec = await json<{
    rankings: { best: { recommendationRef: string } }[];
  }>(
    await h.send('/recommendations', {
      body: JSON.stringify({
        routeIds: [route.id],
        date: '2026-10-10',
        timeZone: 'Europe/London',
      }),
    }),
  );
  const created = await h.send('/tracked-rides', {
    headers: { 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({
      recommendationRef: first(rec.rankings).best.recommendationRef,
      expectedTrackingVersion: 0,
      replaceTrackedRideId: null,
      alerts,
    }),
  });
  assert.equal(created.status, 201);
  const { ride } = await json<{ ride: Ride }>(created);
  if (monitorInitially) await monitor(h, ride.id);
  return ride;
};
export const register = async (
  h: Harness,
  token = 'a'.repeat(64),
  id = crypto.randomUUID(),
  alerts?: DeviceAlerts,
) => {
  const response = await h.send(`/push-devices/${id}`, {
    method: 'PUT',
    body: JSON.stringify({
      token,
      environment: 'sandbox',
      topic: 'com.danbarclay.rideon',
      platform: 'ios',
      alerts,
    }),
  });
  assert.equal(response.status, 200);
  return id;
};
export const change = async (
  h: Harness,
  ride: Ride,
  delta: number,
  edit?: (snapshot: Snapshot) => void,
) => {
  const db = await h.runtime.getD1Database('ROUTES_DB');
  const snapshot = structuredClone(ride.latestAssessment);
  snapshot.pick.candidate.score = ride.baseline.pick.candidate.score + delta;
  snapshot.pick.candidate.recommendationPriority =
    snapshot.pick.candidate.score;
  snapshot.context.best = snapshot.pick;
  edit?.(snapshot);
  const id = crypto.randomUUID();
  await db.batch([
    db
      .prepare('INSERT INTO tracking_assessments VALUES (?,?,?,?,?,?)')
      .bind('alice', ride.id, id, FIXED_NOW, id, JSON.stringify(snapshot)),
    db
      .prepare(
        "UPDATE tracked_rides SET latest_id = ?,refresh_result = 'assessed',version = version + 1 WHERE owner_id = ? AND id = ?",
      )
      .bind(id, 'alice', ride.id),
  ]);
};
export const notifications = (h: Harness, id: string) =>
  h.send(`/tracked-rides/${id}/notifications`).then((r) =>
    json<{
      notifications: {
        id: string;
        status: string;
        devicesAccepted: number;
        devicesPending: number;
        decision: { reasons: string[] };
      }[];
    }>(r),
  );
export const clearCache = async (h: Harness) => {
  const kv = await h.runtime.getKVNamespace('WEATHER_CACHE');
  for (const k of (await kv.list()).keys) await kv.delete(k.name);
};
export const pause = async (h: Harness, until: string | null = null) => {
  const r = await h.send('/users/me/pause', {
    method: 'PUT',
    body: JSON.stringify({ until }),
  });
  assert.equal(r.status, 200);
};
export const resume = async (h: Harness) => {
  assert.equal(
    (await h.send('/users/me/pause', { method: 'DELETE' })).status,
    200,
  );
};
export const monitorState = async (h: Harness, id: string) => {
  const db = await h.runtime.getD1Database('ROUTES_DB');
  return db
    .prepare(
      'SELECT state_json,resume_pending FROM tracking_monitors WHERE owner_id = ? AND plan_id = ?',
    )
    .bind('alice', id)
    .first<{ state_json: string | null; resume_pending: number }>();
};
export const setDeviceAlerts = async (
  h: Harness,
  id: string,
  alerts: DeviceAlerts,
) => {
  const response = await h.send(`/push-devices/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ alerts }),
  });
  assert.equal(response.status, 200);
  return json<{
    device: { id: string; alerts: DeviceAlerts };
    deliveryConfigured: boolean;
  }>(response);
};
export const allDeviceAlerts = {
  rideAlerts: true,
  finalForecast: true,
  sound: true,
};
export const noDeviceAlerts = {
  rideAlerts: false,
  finalForecast: false,
  sound: false,
};
export type DeliveredMessage = {
  reasons: string[];
  aps: {
    sound?: string;
    alert: { title: string; body: string };
    'thread-id': string;
  };
};

export const browserKeys = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
}).privateKey.export({ format: 'jwk' });
export const browserPublic = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(browserKeys.x ?? '', 'base64url'),
  Buffer.from(browserKeys.y ?? '', 'base64url'),
]).toString('base64url');
export const webConfig = JSON.stringify({
  subject: 'mailto:push@example.test',
  publicKey: browserPublic,
  privateKey: browserKeys.d,
});
export const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic-device',
  expirationTime: null,
  keys: {
    p256dh: browserPublic,
    auth: Buffer.alloc(16, 42).toString('base64url'),
  },
};
export const registerBrowser = (
  h: Harness,
  id: string,
  value = subscription,
  token?: string,
) =>
  h.send(`/push-devices/${id}`, {
    method: 'PUT',
    ...(token ? { token } : {}),
    body: JSON.stringify({
      transport: 'web_push',
      platform: 'chrome',
      subscription: value,
    }),
  });
