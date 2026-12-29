import assert from 'node:assert/strict';
import { HttpResponse } from 'msw/http';
import { first, upload } from './client.ts';
import { hourlyForecast, metOffice } from './fixtures.ts';

import {
  clearCache,
  editRoute,
  integration,
  json,
  type Mutation,
  recommend,
  setup,
  track,
} from './tracking-helpers.ts';

for (const change of [
  'stop',
  'erase',
  'replace',
  'preferences',
  'route',
  'delete route',
] as const)
  integration(`a delayed refresh cannot publish after ${change}`, async (h) => {
    const route = await setup(h),
      other = await upload(h, 'Other', -1.1),
      rec = await recommend(h, [route.id, other.id]);
    const saved = await json<Mutation>(
      await track(
        h,
        first(rec.rankings.filter((r) => r.routeId === route.id)).best
          .recommendationRef,
      ),
    );
    await clearCache(h);
    let release = () => {},
      entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    h.use(
      metOffice(async ({ request }) => {
        entered();
        await gate;
        return HttpResponse.json(
          hourlyForecast(request, { values: () => ({ screenTemperature: 5 }) }),
        );
      }),
    );
    const pending = h.send(`/tracked-rides/${saved.ride.id}/refresh`, {
      method: 'POST',
    });
    await started;
    assert.equal(
      (
        await h.send(`/tracked-rides/${saved.ride.id}/refresh`, {
          method: 'POST',
        })
      ).status,
      409,
    );
    let replacement: Promise<Awaited<ReturnType<typeof track>>> | null = null;
    try {
      if (change === 'stop' || change === 'erase') {
        await h.send(`/tracked-rides/${saved.ride.id}`, { method: 'DELETE' });
        if (change === 'erase')
          await h.send(`/tracked-rides/${saved.ride.id}?permanent=true`, {
            method: 'DELETE',
          });
      } else if (change === 'preferences') {
        assert.equal(
          (
            await h.send('/users/me', {
              method: 'PATCH',
              body: JSON.stringify({
                expectedVersion: 1,
                settings: { preferences: { temperature: { comfortMinC: 20 } } },
              }),
            })
          ).status,
          200,
        );
      } else if (change === 'delete route') {
        assert.equal(
          (await h.send(`/routes/${route.id}`, { method: 'DELETE' })).status,
          204,
        );
      } else if (change === 'route') await editRoute(h, route.id);
      else {
        // Replacement commits before its own weather check, which is held by the same gate.
        replacement = track(
          h,
          first(rec.rankings.filter((r) => r.routeId === other.id)).best
            .recommendationRef,
          saved.trackingVersion,
          saved.ride.id,
        );
        // Observe the commit through the API while both weather calls are in flight.
        for (let attempt = 0; attempt < 100; attempt++) {
          const old = await json<Mutation>(
            await h.send(`/tracked-rides/${saved.ride.id}`),
          );
          if (old.ride.state === 'inactive') break;
          if (attempt === 99) assert.fail('Replacement did not commit');
        }
      }
    } finally {
      release();
    }
    const response = await pending;
    if (replacement) assert.equal((await replacement).status, 201);
    if (change === 'erase') assert.equal(response.status, 404);
    else {
      const final = await json<Mutation>(response);
      assert.deepEqual(
        final.ride.latestAssessment,
        saved.ride.latestAssessment,
      );
      if (change === 'route' || change === 'preferences')
        assert.equal(final.ride.refresh.reasonCode, 'inputs_changed');
      else assert.equal(final.ride.state, 'inactive');
    }
  });

integration(
  'a create response cannot return a plan erased during its initial forecast check',
  async (h) => {
    const route = await setup(h),
      rec = await recommend(h, [route.id]);
    await clearCache(h);
    let release = () => {},
      entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    h.use(
      metOffice(async ({ request }) => {
        entered();
        await gate;
        return HttpResponse.json(hourlyForecast(request));
      }),
    );
    const key = crypto.randomUUID(),
      ref = first(rec.rankings).best.recommendationRef;
    const pending = track(h, ref, 0, null, key);
    await started;
    try {
      const list = await json<{ rides: { id: string }[] }>(
        await h.send('/tracked-rides'),
      );
      const id = first(list.rides).id;
      await h.send(`/tracked-rides/${id}`, { method: 'DELETE' });
      await h.send(`/tracked-rides/${id}?permanent=true`, { method: 'DELETE' });
    } finally {
      release();
    }
    assert.equal((await pending).status, 404);
    assert.equal((await track(h, ref, 0, null, key)).status, 409);
  },
);

integration(
  'expired refresh leases expose last-known evidence and older attempts cannot overwrite a newer success',
  async (h) => {
    const route = await setup(h),
      rec = await recommend(h, [route.id]);
    const saved = await json<Mutation>(
      await track(h, first(rec.rankings).best.recommendationRef),
    );
    await clearCache(h);
    let release = () => {},
      entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    h.use(
      metOffice(async ({ request }) => {
        entered();
        await gate;
        return HttpResponse.json(
          hourlyForecast(request, { values: () => ({ screenTemperature: 5 }) }),
        );
      }),
    );
    const older = h.send(`/tracked-rides/${saved.ride.id}/refresh`, {
      method: 'POST',
    });
    await started;
    try {
      const db = await h.runtime.getD1Database('ROUTES_DB');
      await db
        .prepare(
          'UPDATE tracked_rides SET lease_until = ? WHERE owner_id = ? AND id = ?',
        )
        .bind('2026-10-08T00:00:00.000Z', 'alice', saved.ride.id)
        .run();
      const interrupted = await json<Mutation>(
        await h.send(`/tracked-rides/${saved.ride.id}`),
      );
      assert.equal(interrupted.ride.refresh.reasonCode, 'refresh_interrupted');
      assert.equal(interrupted.ride.comparison, null);
      h.use(metOffice());
      const newer = await json<Mutation>(
        await h.send(`/tracked-rides/${saved.ride.id}/refresh`, {
          method: 'POST',
        }),
      );
      assert.equal(newer.ride.refresh.result, 'assessed');
      release();
      const result = await json<Mutation>(await older);
      assert.deepEqual(
        result.ride.latestAssessment,
        newer.ride.latestAssessment,
      );
      assert.equal(result.ride.refresh.result, 'assessed');
    } finally {
      release();
    }
  },
);
