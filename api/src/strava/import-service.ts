import { z } from 'zod';
import { AppError } from '../errors.ts';
import type { Env } from '../types.ts';
import {
  acceptStravaEvent as accept,
  consumeStravaMessage as consume,
  dispatchStravaImports,
  publishStravaJobs,
  runStravaJob,
  startStravaImport,
} from '../worker/wasm.ts';
import { athleteSchema, bridge } from './bridge.ts';
import {
  activitySchema,
  type Connection,
  eventSchema,
  type ImportJob,
  importJobSchema,
  importsEnabled,
  pageSchema,
} from './import-model.ts';
import { deliverImportPush } from './import-push.ts';
import { importStoreBindings } from './import-store.ts';
import { type MatchRoute, matchActivity } from './matching.ts';

const queuedSchema = z.strictObject({
  kind: z.literal('strava_job'),
  id: z.uuid(),
});
type Publish = (jobs: { body: unknown }[]) => Promise<void>;
const clock = () => new Date();

// The Rust dispatcher owns leases, revisions, scheduling and the D1 outbox.
// Keep Worker queue transport, Stitch schema validation and APNs here.
const bindings = (env: Env, now: () => Date = clock, publish?: Publish) => ({
  ...importStoreBindings,
  env,
  now,
  enabled: importsEnabled(env),
  parseJobId: (body: unknown) => queuedSchema.safeParse(body).data?.id,
  parseEvent: (body: unknown) => eventSchema.safeParse(body).data,
  parsePayload: (json: string) => importJobSchema.parse(JSON.parse(json)),
  appError: (error: unknown) => (error instanceof AppError ? error : null),
  verify: (path: string) => bridge(env, path, athleteSchema),
  page: (path: string) => bridge(env, path, pageSchema),
  activity: (path: string) =>
    bridge(env, path, activitySchema, undefined, 8_000_000),
  assess: (
    points: [number, number][],
    saved: { routes: MatchRoute[]; complete: boolean },
  ) =>
    matchActivity(
      points.map(([latitude, longitude]) => ({ latitude, longitude })),
      saved.routes,
      saved.complete,
    ),
  deliver: (job: ImportJob, id: string) => deliverImportPush(env, job, id, now),
  publish: async (messages: { body: unknown }[]) => {
    if (publish) await publish(messages);
    else await env.RIDE_MONITOR_QUEUE.sendBatch(messages);
  },
  queueUnavailable: () => console.error('Strava queue temporarily unavailable'),
});

export const acceptStravaEvent = (env: Env, input: unknown, at: Date) =>
  accept(bindings(env), input, at.getTime());
export const runImportJob = (env: Env, id: string, now: () => Date = clock) =>
  runStravaJob(bindings(env, now), id);
export const dispatchImports = (env: Env, at = new Date(), publish?: Publish) =>
  dispatchStravaImports(bindings(env, clock, publish), at.getTime());
export const publishImportJobs = (
  env: Env,
  at = new Date(),
  publish?: Publish,
) => publishStravaJobs(bindings(env, clock, publish), at.getTime());
export const consumeStravaMessage = (
  body: unknown,
  env: Env,
  now: () => Date = clock,
) => consume(bindings(env, now), body);
export const startDefaultImport = (env: Env, c: Connection, at = new Date()) =>
  startStravaImport(bindings(env), c, at.getTime());
