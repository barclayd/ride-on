import assert from 'node:assert/strict';
import { HttpResponse } from 'msw/http';
import { first, upload } from './client.ts';
import {
  clearCache,
  json,
  recommend,
  routeEntry,
  run,
  setup,
  type Tracked,
  track,
} from './fixed-departure-helpers.ts';
import { hourlyForecast, metOffice } from './fixtures.ts';

run(
  'score badges compare the fixed departure and retain the last change when fixing, moving and releasing it',
  async (h) => {
    const route = await setup(h);
    await h.send('/route-selection', {
      method: 'PUT',
      body: JSON.stringify({ expectedVersion: 0, routeIds: [route.id] }),
    });
    let morning = 18;
    let afternoon = 18;
    let at = '2026-10-09T12:00:00.000Z';
    h.use(
      metOffice(({ request }) =>
        HttpResponse.json(
          hourlyForecast(request, {
            modelRunDate: at,
            values: (hour) => ({
              screenTemperature: hour < 12 ? morning : afternoon,
            }),
          }),
        ),
      ),
    );
    const next = async (minute: number) => {
      at = `2026-10-09T12:${String(minute).padStart(2, '0')}:00.000Z`;
      await clearCache(h);
      await h.restart({ TEST_NOW: at });
    };
    const initial = routeEntry(await recommend(h, [route.id]), route.id).best;
    assert.ok(initial);
    assert.equal(initial.scoreChange, null);
    morning = afternoon = 14;
    await next(1);
    const changed = routeEntry(await recommend(h, [route.id]), route.id).best;
    assert.ok(changed?.scoreChange && changed.scoreChange.by < 0);
    morning = 2;
    afternoon = 18;
    await next(2);
    const plan = await track(h, initial.recommendationRef);
    const fixed = routeEntry(await recommend(h, [route.id]), route.id);
    assert.ok(fixed.best);
    assert.equal(fixed.best.departureAt, initial.departureAt);
    assert.ok(fixed.best.score < changed.score);
    assert.deepEqual(fixed.best.scoreChange, changed.scoreChange);
    morning = 7;
    await next(3);
    const improved = routeEntry(await recommend(h, [route.id]), route.id);
    assert.ok(improved.best && improved.betterDeparture);
    assert.deepEqual(improved.best.scoreChange, {
      from: Math.round(fixed.best.score),
      to: Math.round(improved.best.score),
      by: Math.round(improved.best.score) - Math.round(fixed.best.score),
      changedAt: at,
    });
    await next(4);
    const moved = await track(
      h,
      improved.betterDeparture.recommendationRef,
      plan,
    );
    const afterMove = routeEntry(await recommend(h, [route.id]), route.id).best;
    assert.equal(afterMove?.departureAt, moved.ride.departureAt);
    assert.ok(afterMove && afterMove.score > improved.best.score);
    assert.deepEqual(afterMove.scoreChange, improved.best.scoreChange);
    await next(5);
    await h.send(`/tracked-rides/${moved.ride.id}`, { method: 'DELETE' });
    const released = routeEntry(await recommend(h, [route.id]), route.id);
    assert.equal(released.trackedDeparture, undefined);
    assert.deepEqual(released.best?.scoreChange, improved.best.scoreChange);
  },
);

for (const morningOnly of [false, true]) {
  run(
    `better-time monitoring keeps the original scope and its own route even when another wins (morning-only: ${morningOnly})`,
    async (h) => {
      const route = await setup(h);
      const other = await upload(h, 'Other ride', -2);
      const originalScope = morningOnly
        ? { riding: { window: { start: '09:00', end: '12:00' } } }
        : {};
      const pick = routeEntry(
        await recommend(h, [route.id, other.id], originalScope),
        route.id,
      ).best;
      assert.ok(pick);
      const plan = await track(h, pick.recommendationRef);
      await h.send(`/push-devices/${crypto.randomUUID()}`, {
        method: 'PUT',
        body: JSON.stringify({
          token: 'a'.repeat(64),
          environment: 'sandbox',
          topic: 'com.danbarclay.rideon',
          platform: 'ios',
        }),
      });
      const monitor = () =>
        h.send('/__test/monitor', {
          body: JSON.stringify({ ownerId: 'alice', planId: plan.ride.id }),
        });
      assert.equal((await monitor()).status, 200);
      await clearCache(h);
      await h.restart({ TEST_NOW: '2026-10-09T12:01:00.000Z' });
      h.use(
        metOffice(({ request }) => {
          const own =
            Number(new URL(request.url).searchParams.get('longitude')) > -1.5;
          return HttpResponse.json(
            hourlyForecast(request, {
              modelRunDate: '2026-10-09T12:01:00.000Z',
              values: (hour) => ({
                screenTemperature: own && hour < 12 ? 2 : 18,
                windSpeed10m: own ? 3 : 0,
                max10mWindGust: own ? 4 : 0,
                significantWeatherCode: own ? 3 : 1,
              }),
            }),
          );
        }),
      );
      const tile = routeEntry(
        await recommend(h, [route.id, other.id], {
          riding: { window: { start: '13:00', end: '17:00' } },
        }),
        route.id,
      );
      assert.ok(tile.betterDeparture);
      await h.send(`/tracked-rides/${plan.ride.id}/refresh`, {
        method: 'POST',
      });
      assert.equal((await monitor()).status, 200);
      const current = await json<Tracked>(
        await h.send(`/tracked-rides/${plan.ride.id}`),
      );
      assert.equal(
        current.ride.latestAssessment?.context.best?.routeId,
        other.id,
      );
      const events = await json<{
        notifications: {
          decision: {
            reasons: string[];
            alternative: { routeId: string; departureAt: string } | null;
          };
        }[];
      }>(await h.send(`/tracked-rides/${plan.ride.id}/notifications`));
      const alert = first(events.notifications).decision;
      assert.equal(alert.reasons.includes('better_option'), !morningOnly);
      if (!morningOnly) {
        assert.equal(alert.alternative?.routeId, route.id);
        assert.equal(
          alert.alternative?.departureAt,
          tile.betterDeparture.departureAt,
        );
      }
      assert.deepEqual(current.ride.baseline, plan.ride.baseline);
    },
  );
}
