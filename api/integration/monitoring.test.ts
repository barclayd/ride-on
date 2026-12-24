import assert from 'node:assert/strict';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { HttpResponse, http } from 'msw/http';
import type { Snapshot } from '../src/tracking/model.ts';
import { first } from './client.ts';
import { hourlyForecast, metOffice } from './fixtures.ts';
import { BOB_TOKEN, FIXED_NOW } from './harness.ts';
import {
  change,
  clearCache,
  config,
  json,
  monitor,
  notifications,
  register,
  run,
  seed,
} from './monitoring-helpers.ts';

run(
  'scheduled dispatch is bounded and duplicate-safe; monitoring refreshes without devices and stops at departure',
  async (h) => {
    const ride = await seed(h);
    const calls = h.requests.length;
    await h.restart({ TEST_NOW: '2026-10-09T12:15:00.000Z' });
    const dispatch = () =>
      h.send('/__test/dispatch').then((r) => json<{ jobs: unknown[] }>(r));
    const dispatched = await Promise.all([dispatch(), dispatch()]);
    assert.equal(
      dispatched.reduce((n, r) => n + r.jobs.length, 0),
      1,
    );
    await monitor(h, ride.id);
    assert.equal(h.requests.length, calls);
    await h.restart({ TEST_NOW: '2026-10-09T18:00:00.000Z' });
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, {
            modelRunDate: '2026-10-09T18:00:00.000Z',
            values: () => ({ screenTemperature: 2 }),
          }),
        ),
      ),
    );
    await monitor(h, ride.id);
    assert.ok(h.requests.length > calls);
    assert.equal((await notifications(h, ride.id)).notifications.length, 0);
    const updated = await json<{
      ride: { baseline: Snapshot; latestAssessment: Snapshot };
    }>(await h.send(`/tracked-rides/${ride.id}`));
    assert.deepEqual(updated.ride.baseline, ride.baseline);
    assert.notEqual(
      updated.ride.latestAssessment.pick.candidate.score,
      ride.baseline.pick.candidate.score,
    );
    const after = h.requests.length;
    await h.restart({ TEST_NOW: ride.departureAt });
    await monitor(h, ride.id);
    assert.equal(h.requests.length, after);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    assert.equal(
      (
        await db
          .prepare('SELECT COUNT(*) AS n FROM tracking_monitors')
          .first<{ n: number }>()
      )?.n,
      0,
    );
  },
);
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
  'preference changes refresh quietly and supersede an unsent alert',
  async (h) => {
    const ride = await seed(h);
    await register(h);
    // No credentials: an actual durable pending event remains available for retry.
    await change(h, ride, -6);
    await monitor(h, ride.id);
    assert.equal(
      first((await notifications(h, ride.id)).notifications).devicesPending,
      1,
    );
    const user = await json<{ user: { version: number } }>(
      await h.send('/users/me'),
    );
    const response = await h.send('/users/me', {
      method: 'PATCH',
      body: JSON.stringify({
        expectedVersion: user.user.version,
        settings: { riding: { averageSpeedKph: 23 } },
      }),
    });
    assert.equal(response.status, 200);
    await monitor(h, ride.id);
    assert.equal(
      first((await notifications(h, ride.id)).notifications).status,
      'superseded',
    );
    assert.equal((await notifications(h, ride.id)).notifications.length, 1);
  },
);
run(
  'summary-time outage sends one warning and recovery combines with the latest conditions',
  async (h) => {
    const ride = await seed(h);
    await register(h);
    await clearCache(h);
    const payloads: { reasons: string[] }[] = [];
    const apns = http.post(
      'https://api.sandbox.push.apple.com/3/device/:token',
      async ({ request }) => {
        payloads.push((await request.json()) as { reasons: string[] });
        return new HttpResponse(null, { status: 200 });
      },
    );
    await h.restart({
      APNS_CONFIG_JSON: config,
      TEST_NOW: '2026-10-09T18:00:00.000Z',
    });
    h.use(
      metOffice(() => new HttpResponse(null, { status: 503 })),
      apns,
    );
    await monitor(h, ride.id);
    assert.deepEqual(first(payloads).reasons, [
      'evening_summary',
      'unavailable',
    ]);
    await h.restart({ TEST_NOW: '2026-10-09T19:00:00.000Z' });
    await monitor(h, ride.id);
    assert.equal(payloads.length, 1);
    await h.restart({ TEST_NOW: '2026-10-09T19:15:00.000Z' });
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, { modelRunDate: '2026-10-09T19:15:00.000Z' }),
        ),
      ),
      apns,
    );
    await monitor(h, ride.id);
    assert.equal(payloads.length, 2);
    assert.ok(payloads[1]?.reasons.includes('available_again'));
    await monitor(h, ride.id);
    assert.equal(payloads.length, 2);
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
run(
  'stopping a ride during its background refresh prevents publication and delivery',
  async (h) => {
    const ride = await seed(h);
    await register(h);
    await h.restart({
      APNS_CONFIG_JSON: config,
      TEST_NOW: '2026-10-09T18:00:00.000Z',
    });
    let release = () => {},
      entered = () => {};
    const wait = new Promise<void>((r) => {
      release = r;
    });
    const started = new Promise<void>((r) => {
      entered = r;
    });
    h.use(
      metOffice(async ({ request }) => {
        entered();
        await wait;
        return HttpResponse.json(
          hourlyForecast(request, { modelRunDate: '2026-10-09T18:00:00.000Z' }),
        );
      }),
    );
    const pending = monitor(h, ride.id);
    await started;
    try {
      await h.send(`/tracked-rides/${ride.id}`, { method: 'DELETE' });
    } finally {
      release();
    }
    await pending;
    assert.equal((await notifications(h, ride.id)).notifications.length, 0);
    const current = await json<{
      ride: { baseline: Snapshot; latestAssessment: Snapshot };
    }>(await h.send(`/tracked-rides/${ride.id}`));
    assert.deepEqual(current.ride.latestAssessment, ride.latestAssessment);
  },
);
run(
  'obsolete unsent score changes are cancelled when the current score recovers',
  async (h) => {
    const ride = await seed(h);
    await register(h);
    await change(h, ride, -6);
    await monitor(h, ride.id);
    assert.equal(
      first((await notifications(h, ride.id)).notifications).status,
      'pending',
    );
    await change(h, ride, -2);
    await monitor(h, ride.id);
    assert.equal(
      first((await notifications(h, ride.id)).notifications).status,
      'superseded',
    );
  },
);
run(
  'local midnight tightens tomorrow freshness to the same-day three-hour limit',
  async (h) => {
    const ride = await seed(h);
    await h.restart({ TEST_NOW: '2026-10-09T20:30:00.000Z' });
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, { modelRunDate: '2026-10-09T20:30:00.000Z' }),
        ),
      ),
    );
    await monitor(h, ride.id);
    const calls = h.requests.length;
    const before = await json<{
      ride: { refresh: { assessmentFreshUntil: string } };
    }>(await h.send(`/tracked-rides/${ride.id}`));
    assert.ok(
      before.ride.refresh.assessmentFreshUntil > '2026-10-10T00:00:00.000Z',
    );
    await h.restart({ TEST_NOW: '2026-10-10T00:00:00.000Z' });
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, { modelRunDate: '2026-10-10T00:00:00.000Z' }),
        ),
      ),
    );
    await monitor(h, ride.id);
    assert.ok(h.requests.length > calls);
    const after = await json<{
      ride: { refresh: { lastSuccessfulAssessmentAt: string } };
    }>(await h.send(`/tracked-rides/${ride.id}`));
    assert.equal(
      after.ride.refresh.lastSuccessfulAssessmentAt,
      '2026-10-10T00:00:00.000Z',
    );
  },
);
run(
  'incomplete comparison forecasts are retried even while the chosen departure stays fresh',
  async (h) => {
    const ride = await seed(h);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    const snapshot = structuredClone(ride.latestAssessment);
    snapshot.context.weather.refreshAt = null;
    snapshot.context.coverageComplete = false;
    const assessmentId = crypto.randomUUID();
    await db.batch([
      db
        .prepare('INSERT INTO tracking_assessments VALUES (?,?,?,?,?,?)')
        .bind(
          'alice',
          ride.id,
          assessmentId,
          FIXED_NOW,
          assessmentId,
          JSON.stringify(snapshot),
        ),
      db
        .prepare(
          'UPDATE tracked_rides SET latest_id = ? WHERE owner_id = ? AND id = ?',
        )
        .bind(assessmentId, 'alice', ride.id),
    ]);
    const calls = h.requests.length;
    await h.restart({ TEST_NOW: '2026-10-09T12:15:00.000Z' });
    await monitor(h, ride.id);
    const current = await json<{
      ride: {
        refresh: { lastSuccessfulAssessmentAt: string };
        latestAssessment: Snapshot;
      };
    }>(await h.send(`/tracked-rides/${ride.id}`));
    assert.equal(
      current.ride.refresh.lastSuccessfulAssessmentAt,
      '2026-10-09T12:15:00.000Z',
    );
    assert.equal(current.ride.latestAssessment.context.coverageComplete, true);
    assert.equal(h.requests.length, calls);
  },
);
run(
  'an outage starts at the tightened same-day expiry, not the first later check',
  async (h) => {
    const ride = await seed(h);
    await h.restart({ TEST_NOW: '2026-10-09T20:30:00.000Z' });
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, { modelRunDate: '2026-10-09T20:30:00.000Z' }),
        ),
      ),
    );
    await monitor(h, ride.id);
    await h.restart({ TEST_NOW: '2026-10-10T00:00:00.000Z' });
    h.use(metOffice(() => new HttpResponse(null, { status: 503 })));
    await monitor(h, ride.id);
    const db = await h.runtime.getD1Database('ROUTES_DB');
    const row = await db
      .prepare(
        'SELECT state_json FROM tracking_monitors WHERE owner_id = ? AND plan_id = ?',
      )
      .bind('alice', ride.id)
      .first<{ state_json: string }>();
    assert.ok(row);
    assert.equal(
      JSON.parse(row.state_json).unavailableSince,
      '2026-10-09T23:30:00.000Z',
    );
  },
);
run(
  'checks remain eligible at the next quarter-hour despite time spent processing the previous job',
  async (h) => {
    const ride = await seed(h);
    await h.restart({ TEST_NOW: '2026-10-09T12:00:07.000Z' });
    await monitor(h, ride.id);
    await h.restart({ TEST_NOW: '2026-10-09T12:15:00.000Z' });
    const { jobs } = await json<{ jobs: { planId: string }[] }>(
      await h.send('/__test/dispatch'),
    );
    assert.deepEqual(
      jobs.map((j) => j.planId),
      [ride.id],
    );
  },
);
