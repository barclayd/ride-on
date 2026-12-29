import { z } from 'zod';
import type { Dependencies, Session } from '../app.ts';
import { PUSH_TOPIC, pushConfig } from '../monitoring/apns.ts';
import { browserHtml, browserScript } from '../monitoring/browser-page.ts';
import { deviceAlertsSchema } from '../monitoring/device-alerts.ts';
import { subscriptionSchema, webPushConfig } from '../monitoring/web-push.ts';
import { FINAL_FORECAST_LOCAL_TIME } from '../tracking/alerts.ts';
import { compareTracking } from '../tracking/comparison.ts';
import { refreshServices } from '../tracking/refresh.ts';
import { createTrackingSchema, editTrackingSchema } from '../tracking/store.ts';
import type { library } from './library.ts';

const nativeRegistrationSchema = z.strictObject({
  token: z
    .string()
    .min(32)
    .max(1024)
    .regex(/^(?:[a-fA-F0-9]{2})+$/)
    .transform((s) => s.toLowerCase()),
  environment: z.enum(['sandbox', 'production']),
  topic: z.literal(PUSH_TOPIC),
  platform: z.enum(['ios', 'macos']),
  scope: z.enum(['all', 'tracked_rides']).default('all'),
  alerts: deviceAlertsSchema.optional(),
});
const registrationSchema = z.union([
  nativeRegistrationSchema,
  z.strictObject({
    transport: z.literal('web_push'),
    platform: z.literal('chrome'),
    subscription: subscriptionSchema,
  }),
]);

const pageSchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(20).default(10),
  cursor: z.string().max(1024).optional(),
});
const cursor = z.strictObject({ at: z.iso.datetime(), id: z.uuid() });
export const trackingSchemas = {
  createTracking: createTrackingSchema,
  editTracking: editTrackingSchema,
  stopTracking: z.strictObject({
    permanent: z.enum(['true', 'false']).default('false'),
  }),
  trackingList: pageSchema.extend({
    state: z.enum(['active', 'inactive', 'all']).default('active'),
    routeId: z.uuid().optional(),
  }),
  trackingHistory: pageSchema,
  notificationList: pageSchema.extend({
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
  trackingCursor: cursor.extend({ filter: z.string() }),
  notificationCursor: cursor,
  registerDevice: registrationSchema,
  deviceSettings: z.strictObject({ alerts: deviceAlertsSchema }),
};

async function validatePushKey(key: string) {
  const raw = Uint8Array.from(
    atob(key.replaceAll('-', '+').replaceAll('_', '/')),
    (c) => c.charCodeAt(0),
  );
  await crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
}

export function tracking(
  c: Session,
  deps: Dependencies,
  now: () => Date,
  _lib: ReturnType<typeof library>,
) {
  return {
    ...refreshServices(c.env, deps, now, c.req.raw.signal),
    compareTracking,
    browserHtml,
    browserScript,
    validatePushKey,
    decodeTrackingCursor: (s: string) => JSON.parse(atob(s)),
    encodeTrackingCursor: (value: unknown) => btoa(JSON.stringify(value)),
    finalForecastLocalTime: FINAL_FORECAST_LOCAL_TIME,
    pushSettings: () => {
      const apns = pushConfig(c.env);
      return {
        sandbox: !!apns.sandbox,
        production: !!apns.production,
        publicKey: webPushConfig(c.env)?.publicKey ?? null,
      };
    },
  };
}
