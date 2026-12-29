import { z } from 'zod';
import type { Dependencies } from '../app.ts';
import {
  defaultSettings,
  mergeSettings,
  settingsSchema,
} from '../recommendations/input.ts';
import { preferenceLevels } from '../recommendations/levels.ts';
import { localDate } from '../recommendations/planning.ts';
import { validateInput } from '../request.ts';
import {
  ELEVATION_ATTRIBUTION,
  elevationAlong,
} from '../routes/elevation-profile.ts';
import { importGpx } from '../routes/gpx.ts';
import { gpxDisposition, routeGpx } from '../routes/gpx-file.ts';
import { importSourceRoute } from '../routes/import.ts';
import {
  createD1RouteSelectionStore,
  updateSelectionSchema,
} from '../routes/selection.ts';
import { importRouteSchema, routeSourceProviders } from '../routes/sources.ts';
import {
  createD1RouteStore,
  listRoutesSchema,
  storedRouteSummary,
} from '../routes/store.ts';
import { surfaceSummary } from '../routes/surface.ts';
import {
  routePlanInputSchema,
  routePlanSchema,
} from '../schemas/route-plans.ts';
import type { Env } from '../types.ts';
import {
  createD1UserStore,
  createUserSchema,
  type User,
  updateUserSchema,
} from '../users/model.ts';
import {
  activePause,
  pauseInputSchema,
  readPause,
  validatePauseDate,
} from '../users/pause.ts';
import { weatherProviderIdForPolicy } from '../weather/choices.ts';

export const librarySchemas = {
  uuid: z.uuid(),
  createUser: createUserSchema,
  updateUser: updateUserSchema,
  pause: pauseInputSchema,
  routePlan: routePlanInputSchema,
  storedPlan: routePlanSchema,
  selection: updateSelectionSchema,
  sourceImport: importRouteSchema,
  library: listRoutesSchema,
  geometry: z.strictObject({
    expectedVersion: z.number().int().positive(),
    gpx: z.string().min(1),
  }),
};
export function library(env: Env, deps: Dependencies) {
  const sources = deps.routeSources ?? routeSourceProviders;
  return {
    multipart: (body: Uint8Array<ArrayBuffer>, type: string) =>
      new Response(body, { headers: { 'Content-Type': type } }).formData(),
    decode: (body: ArrayBuffer | Uint8Array) =>
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body),
    users: deps.userStore ?? createD1UserStore(env.ROUTES_DB),
    routes: deps.routeStore ?? createD1RouteStore(env.ROUTES_DB),
    selections:
      deps.routeSelectionStore ?? createD1RouteSelectionStore(env.ROUTES_DB),
    sources,
    descriptors: () =>
      [...sources.values()].map((provider) => provider.descriptor),
    storedRouteSummary,
    surfaceSummary,
    routeGpx,
    gpxDisposition,
    importGpx,
    importSourceRoute,
    attribution: ELEVATION_ATTRIBUTION,
    elevation: (geometry: Parameters<typeof elevationAlong>[0]) =>
      elevationAlong(geometry, {
        get: (key) => env.WEATHER_CACHE.get(key),
        put: (key, value) => env.WEATHER_CACHE.put(key, value),
      }),
    settings: (
      patch?: Parameters<typeof mergeSettings>[0],
      base?: User['settings'],
    ) => validateInput(settingsSchema, mergeSettings(patch ?? {}, base)),
    preferenceLevels,
    weatherProviderIdForPolicy,
    activePause,
    readPause,
    validatePauseDate,
    date: (now: Date, zone = defaultSettings.timeZone, days = 0) =>
      localDate(now, zone).add({ days }).toString(),
  };
}
