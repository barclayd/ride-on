import { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getPath, tryDecode } from 'hono/utils/url';
import type { z } from 'zod';
import { readBoundedBody } from './body.ts';
import { AppError } from './errors.ts';
import { libraryRoutes } from './http/library.ts';
import { createRouter } from './http/routes.ts';
import { resolveAccess } from './identity/access.ts';
import { agentPageHeaders } from './identity/agent-pages.ts';
import { authConfig } from './identity/config.ts';
import { copySessionHeaders } from './identity/routes.ts';
import { ALGORITHM_VERSION } from './recommendations/engine.ts';
import type { ScoreBaselineStore } from './recommendations/score-baselines.ts';
import type { ScoreChangeStore } from './recommendations/score-changes.ts';
import { validateInput } from './request.ts';
import type { recordRecommendation } from './rides/recommendation-snapshot.ts';
import type { RouteSelectionStore } from './routes/selection.ts';
import type { RouteSourceProvider } from './routes/sources.ts';
import type { RouteStore } from './routes/store.ts';
import { importsEnabled } from './strava/import-model.ts';
import type { activeTracking } from './tracking/store.ts';
import type { Bindings, Env } from './types.ts';
import type { UserStore } from './users/model.ts';
import { API_VERSION } from './version.ts';
import type { ForecastCache } from './weather/cache.ts';
import type { ForecastProvider } from './weather/contracts.ts';
import { identity, identitySchemas } from './worker/identity.ts';
import { library, librarySchemas } from './worker/library.ts';
import { planning, planningSchemas } from './worker/planning.ts';
import { rideSchemas, rideServices } from './worker/rides.ts';
import { strava, stravaSchemas } from './worker/strava.ts';
import { tracking, trackingSchemas } from './worker/tracking.ts';
import { dispatch, operations } from './worker/wasm.ts';

export type Dependencies = {
  resolveAccess?: typeof resolveAccess;
  routeStore?: RouteStore;
  routeSelectionStore?: RouteSelectionStore;
  routeSources?: ReadonlyMap<string, RouteSourceProvider>;
  userStore?: UserStore;
  providers?: Readonly<Record<string, ForecastProvider>>;
  scoreBaselines?: ScoreBaselineStore;
  scoreChanges?: ScoreChangeStore;
  activeTracking?: typeof activeTracking;
  cache?: ForecastCache;
  now?: () => Date;
  log?: boolean;
  recordRecommendation?: typeof recordRecommendation;
};

const schemas: Record<string, z.ZodType> = {
  ...librarySchemas,
  ...planningSchemas,
  ...rideSchemas,
  ...identitySchemas,
  ...trackingSchemas,
  ...stravaSchemas,
};
export type Session = Context<Bindings>;

// Request-local references to Workers primitives and SDKs. The Rust router
// selects each operation, access policy, body limit, schema and response.
function bindings(c: Session, deps: Dependencies) {
  const raw = c.req.raw;
  const env = c.env;
  const now = deps.now ?? (() => new Date());
  const stores = () => library(env, deps);
  return {
    env,
    raw,
    now,
    version: API_VERSION,
    algorithm: ALGORITHM_VERSION,
    authConfig: () => authConfig(env),
    importsEnabled: () => importsEnabled(env),
    header: (k: string, v: string) => c.header(k, v),
    json: c.json,
    body: c.body,
    html: c.html,
    redirect: c.redirect,
    parameter: (_name: string, value: string) =>
      tryDecode(value, decodeURIComponent),
    query: () => c.req.query(),
    pageHeaders: () => agentPageHeaders(c),
    error: (
      status: number,
      code: string,
      message: string,
      headers?: Record<string, string>,
    ) => new AppError(status, code, message, headers),
    access: async () => {
      const access = await (deps.resolveAccess ?? resolveAccess)(raw, env);
      c.set('ownerId', access.ownerId);
      copySessionHeaders(access.headers, c.res.headers);
      return access.ownerId;
    },
    bytes: (max: number) => readBoundedBody(raw, max),
    read: async (max: number) => {
      try {
        const bytes = await readBoundedBody(raw, max);
        return JSON.parse(
          new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
            bytes,
          ),
        );
      } catch (e) {
        if (e instanceof AppError) throw e;
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Request body must be valid JSON',
        );
      }
    },
    validate: (name: string, data: unknown) => {
      const schema = schemas[name];
      if (!schema) throw Error('Unknown request schema');
      return validateInput(
        schema,
        data,
        name === 'createTracking' || name === 'editTracking'
          ? 'VALIDATION'
          : 'BAD_REQUEST',
      );
    },
    // Provision only the bindings for the operation selected by Rust.
    // The receiver belongs exclusively to this request.
    loadIdentity() {
      Object.assign(this, identity(c, deps));
    },
    loadLibrary() {
      Object.assign(this, stores());
    },
    loadPlanning() {
      Object.assign(this, stores(), planning(c, deps, now));
    },
    loadRides() {
      Object.assign(this, stores(), rideServices(c));
    },
    loadTracking() {
      const lib = stores();
      Object.assign(this, lib, tracking(c, deps, now, lib));
    },
    loadStrava() {
      Object.assign(this, rideServices(c), strava(c));
    },
  };
}

export const createApp = (dependencies: Dependencies = {}) => {
  const fetch = async (
    raw: Request,
    env: Env,
    executionCtx?: ExecutionContext,
  ) => {
    const start = Date.now();
    const path = getPath(raw);
    const c = new Context<Bindings>(raw, { env, path, executionCtx });
    try {
      const response: Response = await dispatch(
        bindings(c, dependencies),
        raw.method,
        path,
      );
      c.res = response;
    } catch (error) {
      if (error instanceof AppError)
        c.res = c.json(
          { error: { code: error.code, message: error.message } },
          error.status as ContentfulStatusCode,
          error.headers,
        );
      else {
        console.error('Unhandled API error');
        c.res = c.json(
          {
            error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
          },
          500,
        );
      }
    }
    if (dependencies.log !== false)
      console.log(
        `${raw.method} ${new URL(raw.url).pathname} ${c.res.status} ${Date.now() - start}ms`,
      );
    return raw.method === 'HEAD' ? new Response(null, c.res) : c.res;
  };
  return {
    fetch,
    request: (path: string, init: RequestInit = {}, env: Partial<Env> = {}) =>
      fetch(new Request(new URL(path, 'http://localhost'), init), env as Env),
    get routes(): { method: string; path: string }[] {
      return Array.from(operations() as string[], (spec) => ({
        method: spec.split(' ')[0] ?? '',
        path: spec.slice(spec.indexOf(' ') + 1),
      }));
    },
    getOpenAPI31Document(
      config: Parameters<
        ReturnType<typeof createRouter>['getOpenAPI31Document']
      >[0],
    ) {
      const registry = createRouter();
      for (const route of Object.values(libraryRoutes))
        registry.openAPIRegistry.registerPath(route);
      return registry.getOpenAPI31Document(config);
    },
  };
};
