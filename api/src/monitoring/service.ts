import { z } from 'zod';
import { AppError } from '../errors.ts';
import { ALGORITHM_VERSION } from '../recommendations/engine.ts';
import { forecastRefreshSeconds } from '../recommendations/freshness.ts';
import { createD1RouteStore } from '../routes/store.ts';
import type { Snapshot } from '../tracking/model.ts';
import { refreshServices } from '../tracking/refresh.ts';
import type { Env } from '../types.ts';
import { createD1UserStore } from '../users/model.ts';
import { activePause, readPause } from '../users/pause.ts';
import { dispatch_monitors, monitor_ride } from '../worker/wasm.ts';
import { sendPush } from './apns.ts';
import { allowsDeviceAlert, devicePayload } from './device-alerts.ts';
import { pushPayload } from './message.ts';
import { INTERVAL_MS, policyServices } from './policy.ts';

export const jobSchema = z.strictObject({
  ownerId: z.string().min(1).max(256),
  planId: z.uuid(),
});
type Job = z.infer<typeof jobSchema>;
const weatherDueAt = (snapshot: Snapshot, at: Date) => {
  const ttl =
    forecastRefreshSeconds(
      [
        ...snapshot.context.inputs.map((i) => i.date),
        ...(snapshot.context.pinnedInput
          ? [snapshot.context.pinnedInput.date]
          : []),
      ],
      at,
      (snapshot.context.inputs[0] ?? snapshot.context.pinnedInput)?.timeZone ??
        'UTC',
    ) * 1000;
  return Math.min(
    ...snapshot.context.weather.locations.flatMap((l) =>
      l.provenance ? [Date.parse(l.provenance.retrievedAt) + ttl] : [],
    ),
  );
};

export const dispatchMonitoring = (env: Env, at = new Date()) =>
  dispatch_monitors({ env, interval: INTERVAL_MS }, at);

export const monitorRide = (
  env: Env,
  job: Job,
  now: () => Date = () => new Date(),
) =>
  monitor_ride(
    {
      env,
      now,
      interval: INTERVAL_MS,
      algorithm: ALGORITHM_VERSION,
      ...refreshServices(env, {}, now),
      routes: createD1RouteStore(env.ROUTES_DB),
      users: createD1UserStore(env.ROUTES_DB),
      error: (status: number, code: string, message: string) =>
        new AppError(status, code, message),
      readPause,
      activePause,
      weatherDueAt,
      ...policyServices,
      allowsDeviceAlert,
      devicePayload,
      pushPayload,
      sendPush,
    },
    job,
  );

export const consumeMonitoring = async (
  batch: MessageBatch<unknown>,
  env: Env,
  now: () => Date = () => new Date(),
) => {
  for (const message of batch.messages) {
    const parsed = jobSchema.safeParse(message.body);
    if (!parsed.success) {
      message.ack();
      continue;
    }
    try {
      await monitorRide(env, parsed.data, now);
      message.ack();
    } catch {
      console.error('ride_monitor_failed');
      message.retry({ delaySeconds: 900 });
    }
  }
};
