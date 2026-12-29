import { timingSafeEqual } from 'node:crypto';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { Session } from '../app.ts';
import { sha256 } from '../identity/browser.ts';
import {
  athleteSchema,
  bridge,
  configured,
  historySchema,
} from '../strava/bridge.ts';
import {
  DAY,
  FRESHNESS,
  presentActivity,
  presentRideDate,
  type RideHistoryRow,
  stravaId,
} from '../strava/import-model.ts';
import {
  publishImportJobs,
  startDefaultImport,
} from '../strava/import-service.ts';
import { initializeImports, scheduleScan } from '../strava/import-store.ts';
import { cleanStravaFlows } from '../strava/routes.ts';

const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const historyPage = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(300).optional(),
});
export const stravaSchemas = {
  stravaId,
  stravaRequest: opaque,
  stravaCode: z.string().min(1).max(2048),
  stravaScope: z.string().max(512),
  stravaStart: z.strictObject({
    state: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
    codeChallenge: opaque,
  }),
  stravaComplete: z.strictObject({
    requestId: opaque,
    codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  }),
  stravaPage: z.strictObject({
    page: z.coerce.number().int().min(1).max(9999).default(1),
  }),
  stravaImport: z.strictObject({
    after: z.iso.datetime().optional(),
    before: z.iso.datetime().optional(),
  }),
  historyPage,
  historyFilter: historyPage.extend({
    status: z.enum(['review', 'all']).default('all'),
  }),
  historyCursor: z.tuple([z.iso.date(), z.string().min(1).max(80)]),
  historyChoice: z.strictObject({
    expectedVersion: z.number().int().positive(),
    routeId: z.uuid().nullable(),
  }),
};
const configuration = z.object({
  clientId: z.string().regex(/^[1-9][0-9]*$/),
  callbackUrl: z.literal('https://stravastitch.com/auth/ride-on/callback'),
  scopes: z.array(z.string()).max(12),
});
const cookieName = '__Host-ride-on.strava';
const cookieOptions = {
  secure: true,
  httpOnly: true,
  sameSite: 'Lax' as const,
  path: '/',
};

export function strava(c: Session) {
  return {
    stravaConfigured: () => configured(c.env),
    stravaRandom: () =>
      btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', ''),
    stravaDigest: sha256,
    stravaSetCookie: (id: string) =>
      setCookie(c, cookieName, id, { ...cookieOptions, maxAge: 600 }),
    stravaDeleteCookie: () => deleteCookie(c, cookieName, cookieOptions),
    stravaCookieMatches: (id: string) => {
      const encoder = new TextEncoder();
      const cookie = encoder.encode(getCookie(c, cookieName) ?? '');
      const state = encoder.encode(id);
      return cookie.length === state.length && timingSafeEqual(cookie, state);
    },
    stravaDuplicate: (key: string) => (c.req.queries(key)?.length ?? 0) > 1,
    stravaConfiguration: () => bridge(c.env, '/configuration', configuration),
    stravaExchange: (body: { code: string; scopes: string }) =>
      bridge(c.env, '/exchange', athleteSchema, body),
    stravaAthlete: (path: string) => bridge(c.env, path, athleteSchema),
    stravaHistory: (path: string) => bridge(c.env, path, historySchema),
    stravaURL: (url: string, params: Record<string, string>, base?: string) => {
      const target = new URL(url, base);
      target.search = new URLSearchParams(params).toString();
      return target.href;
    },
    stravaText: c.text,
    stravaInitialImportError: () =>
      console.error('Strava initial import will retry on schedule'),
    cleanStravaFlows,
    startDefaultImport,
    initializeImports,
    scheduleScan,
    publishImportJobs,
    stravaDay: DAY,
    stravaFreshness: FRESHNESS,
    presentRideDate,
    presentActivity,
    presentRideDates: (rows: RideHistoryRow[]) => rows.map(presentRideDate),
  };
}
