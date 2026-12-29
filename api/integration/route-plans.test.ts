import assert from 'node:assert/strict';
import { errorSchema } from '../src/schemas/library.ts';
import type { RoutePlan } from '../src/schemas/route-plans.ts';
import { integration } from './api-helpers.ts';
import { upload } from './client.ts';
import { BOB_TOKEN, FIXED_NOW, type Harness } from './harness.ts';

const today = '2026-10-09';
const last = '2026-10-15';
const window = { start: '10:00', end: '15:00' };
const select = async (h: Harness, routeIds: string[], expectedVersion = 0) => {
  const response = await h.send('/route-selection', {
    method: 'PUT',
    body: JSON.stringify({ routeIds, expectedVersion }),
  });
  assert.equal(response.status, 200);
};
const put = (
  h: Harness,
  id: string,
  date = today,
  window: unknown = null,
  token?: string,
) =>
  h.send(`/route-plans/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ date, window }),
    token,
  });
const remove = (h: Harness, id: string, token?: string) =>
  h.send(`/route-plans/${id}`, { method: 'DELETE', token });
const plans = async (h: Harness, token?: string) => {
  const response = await h.send('/route-plans', { token });
  assert.equal(response.status, 200);
  return ((await response.json()) as { plans: RoutePlan[] }).plans;
};
const error = async (
  response: Awaited<ReturnType<typeof put>>,
  status: number,
  code: string,
) => {
  assert.equal(response.status, status);
  assert.equal(errorSchema.parse(await response.json()).error.code, code);
};

integration(
  'plans require a session and an owned, shortlisted route',
  async (h) => {
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const path = method === 'GET' ? '/route-plans' : '/route-plans/invalid';
      assert.equal((await h.send(path, { method, token: null })).status, 401);
    }
    const { id } = await upload(h);
    await error(await put(h, crypto.randomUUID()), 404, 'ROUTE_NOT_FOUND');
    await error(await put(h, id), 422, 'ROUTE_NOT_SHORTLISTED');
    await select(h, [id]);
    await error(
      await put(h, id, today, null, BOB_TOKEN),
      404,
      'ROUTE_NOT_FOUND',
    );
    for (const date of ['2026-10-08', '2026-10-16', '2026-10-32']) {
      await error(await put(h, id, date), 422, 'PLAN_DATE_OUT_OF_RANGE');
    }
    for (const invalid of [
      'morning',
      { start: '9:00', end: '15:00' },
      { start: '15:00', end: '10:00' },
      { ...window, extra: true },
    ])
      await error(await put(h, id, today, invalid), 400, 'BAD_REQUEST');
    assert.deepEqual(await plans(h), []);
    assert.equal((await put(h, id)).status, 200);
    assert.deepEqual(await plans(h, BOB_TOKEN), []);
    assert.equal((await remove(h, id, BOB_TOKEN)).status, 204);
    assert.equal((await plans(h)).length, 1);
    for (let i = 0; i < 2; i++) {
      const response = await remove(h, id);
      assert.equal(response.status, 204);
      assert.equal(await response.text(), '');
    }
    assert.deepEqual(await plans(h), []);
  },
);

integration(
  'a plan replaces the previous day and window and can follow the profile during a pause',
  async (h) => {
    const { id } = await upload(h);
    await select(h, [id]);
    const user = await h.send('/users', {
      body: JSON.stringify({ displayName: 'Rider' }),
    });
    assert.equal(user.status, 201);
    for (const [date, choice] of [
      [today, window],
      [last, 'daylight'],
      [last, null],
    ] as const) {
      const response = await put(h, id, date, choice);
      assert.equal(response.status, 200);
      const plan = { routeId: id, date, window: choice, updatedAt: FIXED_NOW };
      assert.deepEqual(await response.json(), { plan });
      assert.deepEqual(await plans(h), [plan]);
    }
    const db = await h.runtime.getD1Database('ROUTES_DB');
    assert.deepEqual(
      await db
        .prepare("SELECT window_json FROM route_plans WHERE owner_id = 'alice'")
        .first(),
      { window_json: null },
    );
    assert.equal(
      (
        await h.send('/users/me', {
          method: 'PATCH',
          body: JSON.stringify({
            expectedVersion: 1,
            settings: { planning: { window } },
          }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await h.send('/users/me/pause', {
          method: 'PUT',
          body: JSON.stringify({ until: null }),
        })
      ).status,
      200,
    );
    await h.restart();
    assert.deepEqual(await plans(h), [
      { routeId: id, date: last, window: null, updatedAt: FIXED_NOW },
    ]);
  },
);

integration(
  'plan dates roll over at local midnight even across a clock change',
  async (h) => {
    const { id } = await upload(h);
    await select(h, [id]);
    const user = await h.send('/users', {
      body: JSON.stringify({
        displayName: 'Rider',
        settings: { timeZone: 'America/New_York' },
      }),
    });
    assert.equal(user.status, 201);
    await h.restart({ TEST_NOW: '2026-11-02T04:59:59.000Z' });
    await error(await put(h, id, '2026-11-08'), 422, 'PLAN_DATE_OUT_OF_RANGE');
    assert.equal((await put(h, id, '2026-11-07')).status, 200);
    assert.equal((await put(h, id, '2026-11-01')).status, 200);
    assert.equal((await plans(h))[0]?.date, '2026-11-01');
    await h.restart({ TEST_NOW: '2026-11-02T05:00:00.000Z' });
    assert.deepEqual(await plans(h), []);
    await error(await put(h, id, '2026-11-01'), 422, 'PLAN_DATE_OUT_OF_RANGE');
    assert.equal((await put(h, id, '2026-11-08')).status, 200);
  },
);

integration(
  'swaps, removals and library deletion drop just the affected plans',
  async (h) => {
    const a = await upload(h, 'A');
    const b = await upload(h, 'B');
    const c = await upload(h, 'C');
    await select(h, [a.id, b.id]);
    assert.equal((await put(h, a.id)).status, 200);
    assert.equal((await put(h, b.id, last)).status, 200);
    await select(h, [b.id, a.id], 1);
    assert.equal((await plans(h)).length, 2);
    await select(h, [b.id, c.id], 2);
    assert.deepEqual(
      (await plans(h)).map((p) => p.routeId),
      [b.id],
    );
    await select(h, [b.id, a.id], 3);
    assert.deepEqual(
      (await plans(h)).map((p) => p.routeId),
      [b.id],
    );
    const [save] = await Promise.all([put(h, a.id), select(h, [b.id], 4)]);
    assert.ok([200, 422].includes(save.status));
    assert.deepEqual(
      (await plans(h)).map((p) => p.routeId),
      [b.id],
    );
    assert.equal(
      (await h.send(`/routes/${b.id}`, { method: 'DELETE' })).status,
      204,
    );
    assert.deepEqual(await plans(h), []);
  },
);
