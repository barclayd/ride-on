import { z } from 'zod';
import { AppError } from '../errors.ts';
import { ALGORITHM_VERSION } from '../recommendations/engine.ts';
import { fingerprint } from '../recommendations/fingerprint.ts';
import {
  recommendationWithSettings,
  resolvedRecommendationSchema,
  ridingWindowSchema,
} from '../recommendations/input.ts';
import { preferenceLevels } from '../recommendations/levels.ts';
import { localDate } from '../recommendations/planning.ts';
import { presentRoute } from '../recommendations/presentation.ts';
import {
  type ComparisonContext,
  evaluateComparisons,
} from '../recommendations/service.ts';
import { importRouteFile, routeFileSchema } from '../routes/file.ts';
import { routeGpx } from '../routes/gpx-file.ts';
import {
  createD1RouteStore,
  type RouteStore,
  storedRouteSummary,
} from '../routes/store.ts';
import type { Env } from '../types.ts';
import { createD1UserStore, type UserStore } from '../users/model.ts';
import { runAgent } from '../worker/wasm.ts';

const planning = {
  date: z.iso
    .date()
    .describe('Ride date in the rider’s saved time zone (YYYY-MM-DD).'),
  window: ridingWindowSchema
    .optional()
    .describe(
      'Full-ride window in local time. Defaults to the rider’s saved planning window.',
    ),
  includeReplay: z
    .boolean()
    .default(false)
    .describe(
      'Include the normalised weather, geometry and engine inputs for independent offline replay. Can produce a large result.',
    ),
};
const routeName = z.string().trim().min(1).max(160).optional();
export type AgentDependencies = ComparisonContext['dependencies'] & {
  routeStore?: RouteStore;
  userStore?: UserStore;
  now?: () => Date;
};
export type AgentOperation = {
  name: string;
  description: string;
  inputSchema: z.ZodObject<z.ZodRawShape, z.core.$strict>;
  requiredScopes: readonly string[];
  write: boolean;
  run: (input: unknown) => Promise<Record<string, unknown>>;
};

export const createAgentOperations = (
  env: Env,
  ownerId: string,
  signal: AbortSignal,
  dependencies: AgentDependencies = {},
) => {
  const operations: AgentOperation[] = [];
  const store = dependencies.routeStore ?? createD1RouteStore(env.ROUTES_DB);
  const users = dependencies.userStore ?? createD1UserStore(env.ROUTES_DB);
  const now = dependencies.now ?? (() => new Date());
  const services = {
    env,
    now,
    users,
    store,
    preferenceLevels,
    storedRouteSummary,
    routeGpx,
    importRouteFile,
    fingerprint,
    presentRoute,
    evaluateComparisons,
    algorithm: ALGORITHM_VERSION,
    revision: env.CF_VERSION_METADATA?.tag || null,
    error: (status: number, code: string, message: string) =>
      new AppError(status, code, message),
    daysAhead: (at: Date, zone: string, date: string) =>
      localDate(at, zone).until(date).days,
    resolveInput: (...args: Parameters<typeof recommendationWithSettings>) =>
      resolvedRecommendationSchema.parse(recommendationWithSettings(...args)),
    context: (startedAt: Date, includeReplay: boolean) => ({
      env,
      ownerId,
      signal,
      now,
      startedAt,
      includeReplay,
      // Agent previews must not change the app's saved comparison baselines.
      dependencies: { ...dependencies, scoreBaselines: async () => new Map() },
    }),
    limitations: [
      'Best means best among the supplied routes and evaluated departure slots.',
      'Forecast conditions can change; recheck at weather.refreshAt. Missing evidence is not proof of suitable conditions.',
      'Scores use the saved riding speed and preferences; they do not certify road safety or route access.',
    ],
  };
  const tool = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: z.ZodObject<S, z.core.$strict>,
    requiredScopes: string[],
    write = false,
  ) => {
    operations.push({
      name,
      description,
      inputSchema,
      requiredScopes,
      write,
      run: (input) =>
        runAgent(services, ownerId, name, inputSchema.parse(input)),
    });
  };
  tool(
    'get_preferences',
    'Read the signed-in rider’s saved preferences, minimum conditions, riding speed, time zone and planning settings. Never accepts a user ID.',
    z.strictObject({}),
    ['preferences:read'],
  );
  tool(
    'list_routes',
    'List the authorised rider’s saved route library, including route IDs, distances, ascent and source details. Follow nextCursor until null for the complete library.',
    z.strictObject({
      limit: z.number().int().min(1).max(100).default(25),
      cursor: z.uuid().optional(),
    }),
    ['routes:read'],
  );
  tool(
    'get_route_file',
    'Export a saved route’s track as GPX, for maps and other planning tools. The track is Ride On’s simplified latitude/longitude geometry: it has no elevation, so use ascentM for climbing.',
    z.strictObject({ routeId: z.uuid() }),
    ['routes:read'],
  );
  tool(
    'add_route',
    'Save a GPX document or base64 FIT activity/course in the rider’s library. This is a persistent change. Identical file bytes and name are deduplicated; it does not select, schedule or log a ride.',
    z.strictObject({ file: routeFileSchema, name: routeName }),
    ['routes:write'],
    true,
  );
  tool(
    'score_routes',
    'Score and compare 1–12 saved routes for a date and full-ride window using the rider’s current preferences and the shared Ride On algorithm. Returns scores, explanations, minimum-condition checks, coverage and forecast evidence.',
    z.strictObject({
      routeIds: z
        .array(z.uuid())
        .min(1)
        .max(12)
        .refine((ids) => new Set(ids).size === ids.length),
      ...planning,
    }),
    ['rides:score', 'preferences:read', 'routes:read'],
  );
  tool(
    'score_route_file',
    'Score a raw GPX document or base64 FIT activity/course without saving it. Use this to evaluate routes discovered elsewhere. Returns the same algorithm, personal preferences, explanations and evidence as saved-route scoring.',
    z.strictObject({ file: routeFileSchema, name: routeName, ...planning }),
    ['rides:score', 'preferences:read'],
  );
  return operations;
};
