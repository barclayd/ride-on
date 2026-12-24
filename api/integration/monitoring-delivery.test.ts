import assert from 'node:assert/strict';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { HttpResponse, http } from 'msw/http';
import { first } from './client.ts';
import { metOffice } from './fixtures.ts';
import { BOB_TOKEN, FIXED_NOW } from './harness.ts';
import {
  change,
  config,
  json,
  monitor,
  notifications,
  register,
  run,
  seed,
} from './monitoring-helpers.ts';

run(
  'one APNs success advances the reference; a second device retries independently after restart without duplicate sends',
  async (h) => {
    const ride = await seed(h);
    const firstDevice = await register(h),
      secondDevice = await register(h, 'b'.repeat(64));
    await h.restart({ APNS_CONFIG_JSON: config });
    const sends: string[] = [],
      ids: string[] = [],
      jwt: string[] = [];
    let fail = true;
    h.use(
      metOffice(),
      http.post(
        'https://api.sandbox.push.apple.com/3/device/:token',
        async ({ request, params }) => {
          const token = String(params.token);
          sends.push(token);
          const apnsId = request.headers.get('apns-id');
          assert.ok(apnsId);
          ids.push(apnsId);
          const header = request.headers.get('authorization');
          assert.ok(header);
          const authorization = header.slice(7);
          jwt.push(authorization);
          assert.equal(decodeProtectedHeader(authorization).kid, 'BBBBBBBBBB');
          assert.equal(decodeJwt(authorization).iss, 'AAAAAAAAAA');
          assert.equal(request.headers.get('apns-push-type'), 'alert');
          assert.equal(request.headers.get('apns-collapse-id'), ride.id);
          const payload = (await request.json()) as {
            trackedRideId: string;
            reasons: string[];
          };
          assert.equal(payload.trackedRideId, ride.id);
          assert.ok(payload.reasons.includes('score_worsened'));
          return fail && token.startsWith('b')
            ? HttpResponse.json(
                { reason: 'ServiceUnavailable' },
                { status: 503 },
              )
            : new HttpResponse(null, { status: 200 });
        },
      ),
    );
    await change(h, ride, -6);
    await Promise.all([monitor(h, ride.id), monitor(h, ride.id)]);
    assert.equal(sends.length, 2);
    let history = (await notifications(h, ride.id)).notifications;
    assert.equal(first(history).devicesAccepted, 1);
    assert.equal(first(history).devicesPending, 1);
    await monitor(h, ride.id);
    assert.equal(sends.length, 2);
    fail = false;
    await h.restart({ TEST_NOW: '2026-10-09T12:15:00.000Z' });
    await monitor(h, ride.id);
    assert.equal(sends.filter((s) => s.startsWith('a')).length, 1);
    assert.equal(sends.filter((s) => s.startsWith('b')).length, 2);
    assert.equal(ids[2], ids[sends[0]?.startsWith('b') ? 0 : 1]);
    assert.equal(new Set(jwt).size, 1);
    history = (await notifications(h, ride.id)).notifications;
    assert.equal(first(history).devicesAccepted, 2);
    await change(h, ride, -12);
    await monitor(h, ride.id);
    assert.equal(sends.length, 3);
    await h.restart({ TEST_NOW: '2026-10-09T15:00:00.000Z' });
    await monitor(h, ride.id);
    assert.equal(sends.length, 5);
    await h.send(`/push-devices/${firstDevice}`, { method: 'DELETE' });
    await h.send(`/push-devices/${secondDevice}`, { method: 'DELETE' });
    assert.equal(
      first((await notifications(h, ride.id)).notifications).devicesAccepted,
      2,
    );
    assert.equal(
      (
        await h.send(`/tracked-rides/${ride.id}/notifications`, {
          token: BOB_TOKEN,
        })
      ).status,
      404,
    );
  },
);
run(
  'a stopped plan cancels retries and erasure removes its monitoring and notification records',
  async (h) => {
    const ride = await seed(h);
    await register(h);
    await h.restart({ APNS_CONFIG_JSON: config });
    let count = 0;
    h.use(
      metOffice(),
      http.post('https://api.sandbox.push.apple.com/3/device/:token', () => {
        count++;
        return HttpResponse.json(
          { reason: 'TooManyRequests' },
          { status: 429 },
        );
      }),
    );
    await change(h, ride, -6);
    await monitor(h, ride.id);
    assert.equal(count, 1);
    await h.send(`/tracked-rides/${ride.id}`, { method: 'DELETE' });
    await h.restart({ TEST_NOW: '2026-10-09T12:15:00.000Z' });
    await monitor(h, ride.id);
    assert.equal(count, 1);
    assert.equal(
      first((await notifications(h, ride.id)).notifications).status,
      'cancelled',
    );
    await h.send(`/tracked-rides/${ride.id}?permanent=true`, {
      method: 'DELETE',
    });
    assert.equal(
      (await h.send(`/tracked-rides/${ride.id}/notifications`)).status,
      404,
    );
    const db = await h.runtime.getD1Database('ROUTES_DB');
    assert.equal(
      (
        await db
          .prepare('SELECT COUNT(*) AS n FROM push_deliveries')
          .first<{ n: number }>()
      )?.n,
      0,
    );
  },
);
run(
  'APNs invalid tokens retire only the affected device; registration during a 410 response survives',
  async (h) => {
    const ride = await seed(h);
    const id = await register(h);
    await h.restart({ APNS_CONFIG_JSON: config });
    let release = () => {},
      entered = () => {};
    const wait = new Promise<void>((r) => {
      release = r;
    });
    const started = new Promise<void>((r) => {
      entered = r;
    });
    h.use(
      metOffice(),
      http.post(
        'https://api.sandbox.push.apple.com/3/device/:token',
        async () => {
          entered();
          await wait;
          return HttpResponse.json(
            { reason: 'Unregistered', timestamp: Date.parse(FIXED_NOW) },
            { status: 410 },
          );
        },
      ),
    );
    await change(h, ride, -6);
    const pending = monitor(h, ride.id);
    await started;
    try {
      await register(h, 'b'.repeat(64), id);
    } finally {
      release();
    }
    await pending;
    assert.equal(
      (await json<{ devices: unknown[] }>(await h.send('/push-devices')))
        .devices.length,
      1,
    );
    h.use(
      metOffice(),
      http.post('https://api.sandbox.push.apple.com/3/device/:token', () =>
        HttpResponse.json({ reason: 'BadDeviceToken' }, { status: 400 }),
      ),
    );
    await change(h, ride, -7);
    await monitor(h, ride.id);
    assert.equal(
      (await json<{ devices: unknown[] }>(await h.send('/push-devices')))
        .devices.length,
      0,
    );
  },
);
run(
  'permanent APNs payload errors do not regenerate a poison notification on every tick',
  async (h) => {
    const ride = await seed(h);
    await register(h);
    await h.restart({ APNS_CONFIG_JSON: config });
    let calls = 0;
    h.use(
      metOffice(),
      http.post('https://api.sandbox.push.apple.com/3/device/:token', () => {
        calls++;
        return HttpResponse.json({ reason: 'BadPayload' }, { status: 400 });
      }),
    );
    await change(h, ride, -6);
    await monitor(h, ride.id);
    await h.restart({ TEST_NOW: '2026-10-09T12:15:00.000Z' });
    await monitor(h, ride.id);
    assert.equal(calls, 1);
    assert.equal(
      first((await notifications(h, ride.id)).notifications).status,
      'failed',
    );
  },
);
