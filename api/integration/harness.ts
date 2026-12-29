import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { RouteConfig } from '@hono/zod-openapi';
import { build, type Plugin } from 'esbuild';
import {
  convertV4MiniflareOptions,
  Miniflare,
  type Request as RuntimeRequest,
  Response as RuntimeResponse,
  type V4MiniflareOptions,
} from 'miniflare';
import { getResponse, type RequestHandler } from 'msw';
import { libraryRoutes } from '../src/http/library.ts';
import { freshStorage, storage } from './storage.ts';

export const FIXED_NOW = '2026-10-09T12:00:00.000Z';
export const RIDE_DATE = '2026-10-10';
export const ALICE_TOKEN = 'integration-alice-token-not-a-real-secret';
export const BOB_TOKEN = 'integration-bob-token-not-a-real-secret';
export const WEATHER_KEY = 'integration-met-office-key-not-a-real-secret';
const workerRoot = fileURLToPath(new URL('../', import.meta.url).href);
let bundle: ReturnType<typeof bundleWorker> | undefined;
const bundleWorker = (plugins: Plugin[] = []) =>
  Promise.all([
    build({
      plugins: [
        ...plugins,
        {
          name: 'worker-wasm',
          setup(build) {
            build.onResolve({ filter: /ride_bg\.wasm$/ }, () => ({
              path: './ride_bg.wasm',
              external: true,
            }));
          },
        },
      ],
      absWorkingDir: workerRoot,
      entryPoints: ['integration/worker-entry.ts'],
      bundle: true,
      minifyWhitespace: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      mainFields: ['module', 'main'],
      external: ['node:*', 'cloudflare:*'],
    }).then((result) => {
      const output = result.outputFiles[0];
      if (!output) throw new Error('Integration Worker did not bundle.');
      return output.text;
    }),
    readFile(
      fileURLToPath(
        new URL('../rust/target/worker/ride_bg.wasm', import.meta.url).href,
      ),
    ),
  ]);

const standardBundle = () => (bundle ??= bundleWorker());

const defaults = {
  AUTH_CONFIG_JSON: JSON.stringify({
    secret: 'synthetic-session-secret-for-integration-tests-only',
    baseUrl: 'https://api.ride-on.test',
  }),
  TEST_NOW: FIXED_NOW,
  STRAVA_ENABLED: 'false',
  STRAVA_IMPORT_ENABLED: 'false',
  RIDE_MONITORING: 'enabled',
  APNS_CONFIG_JSON: '',
  WEB_PUSH_CONFIG_JSON: '',
  GROUND_EVIDENCE_MODE: 'non-commercial',
  ELEVATION_MODE: 'non-commercial',
  RIDE_LEARNING_WEATHER_MODE: 'off',
  MET_OFFICE_API_KEY: WEATHER_KEY,
  MET_OFFICE_BPF_API_KEY: 'integration-bpf-key-not-a-real-secret',
  APPLE_WEATHER_CONFIG_JSON: '',
  CWA_API_KEY: '',
};

export const createHarness = async (
  overrides: Partial<typeof defaults> = {},
  experiment?: { plugins: Plugin[]; wasm?: Uint8Array<ArrayBuffer> },
  session?: { start: number; expires: number },
) => {
  let handlers: RequestHandler[] = [];
  const unexpected: string[] = [];
  const handlerErrors: unknown[] = [];
  const requests: Request[] = [];
  const bindings = { ...defaults, ...overrides };
  const dispatch = async (outgoing: RuntimeRequest) => {
    const request = new Request(outgoing.url, {
      method: outgoing.method,
      headers: [...outgoing.headers],
      redirect: outgoing.redirect,
      ...(!['GET', 'HEAD'].includes(outgoing.method)
        ? { body: await outgoing.arrayBuffer() }
        : {}),
    });
    requests.push(request.clone());
    try {
      const response = await getResponse(handlers, request);
      if (!response) {
        unexpected.push(`${request.method} ${request.url}`);
        return new RuntimeResponse('Unhandled integration request', {
          status: 599,
        });
      }
      // Response.error() represents an interrupted connection, not an HTTP 500.
      if (response.type === 'error') return RuntimeResponse.error();
      return new RuntimeResponse(await response.arrayBuffer(), {
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
      });
    } catch (error) {
      handlerErrors.push(error);
      return new RuntimeResponse('Integration handler failed', {
        status: 599,
      });
    }
  };
  const [[script, wasm], files] = await Promise.all([
    experiment ? bundleWorker(experiment.plugins) : standardBundle(),
    freshStorage(),
  ]);
  const options: V4MiniflareOptions = {
    ...storage,
    resourcePersistencePath: files.path,
    modules: [
      { type: 'ESModule', path: 'worker.mjs', contents: script },
      { type: 'CompiledWasm', path: 'ride_bg.wasm', contents: wasm },
      ...(experiment?.wasm
        ? [
            {
              type: 'CompiledWasm' as const,
              path: 'batch.wasm',
              contents: experiment.wasm,
            },
          ]
        : []),
    ],
    compatibilityFlags: ['nodejs_compat'],
    bindings,
    // MSW resolves every actual Worker subrequest. There is deliberately no
    // network fallback: an absent handler fails teardown even if the API catches it.
    outboundService: dispatch,
    serviceBindings: { STRAVA_STITCH: dispatch },
  };
  const runtime = new Miniflare(convertV4MiniflareOptions(options));
  const dispose = async () => {
    try {
      await runtime.dispose();
    } finally {
      await files.remove();
    }
  };
  try {
    const db = await runtime.getD1Database('ROUTES_DB');
    // Product scenarios use real, expiring D1 sessions. OAuth scenarios start
    // empty and create their identities through the mocked provider boundary.
    if (overrides.AUTH_CONFIG_JSON === undefined) {
      const now = new Date(session?.start ?? Date.now()).toISOString();
      const expiresAt = new Date(
        session?.expires ?? Date.now() + 86400000,
      ).toISOString();
      for (const [ownerId, token] of [
        ['alice', ALICE_TOKEN],
        ['bob', BOB_TOKEN],
      ]) {
        await db.batch([
          db
            .prepare(
              'INSERT INTO auth_user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)',
            )
            .bind(ownerId, ownerId, `${ownerId}@example.test`, now, now),
          db
            .prepare(
              'INSERT INTO auth_session (id, userId, token, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
            )
            .bind(`session-${ownerId}`, ownerId, token, expiresAt, now, now),
          db
            .prepare(
              'INSERT INTO auth_user_owners (auth_user_id, owner_id) VALUES (?, ?)',
            )
            .bind(ownerId, ownerId),
        ]);
      }
    }
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    runtime,
    requests,
    unexpected,
    handlerErrors,
    use: (...next: RequestHandler[]) => {
      handlers = next;
    },
    restart: async (overrides: Partial<typeof bindings> = {}) => {
      Object.assign(bindings, overrides);
      await runtime.setOptions(
        convertV4MiniflareOptions({ ...options, bindings }),
      );
    },
    send: async (
      path: string,
      init: {
        method?: string;
        body?: string;
        contentType?: string;
        token?: string | null;
        headers?: Record<string, string>;
      } = {},
    ) => {
      const method = init.method ?? (init.body === undefined ? 'GET' : 'POST');
      const response = await runtime.dispatchFetch(
        new URL(path, 'https://api.ride-on.test').href,
        {
          method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
          headers: {
            ...(init.token === null
              ? {}
              : { Authorization: `Bearer ${init.token ?? ALICE_TOKEN}` }),
            'Content-Type': init.contentType ?? 'application/json',
            ...init.headers,
          },
          body: init.body,
          redirect: 'manual',
        },
      );
      // Validate the actual Workers/D1 responses against the API-owned schemas.
      const pathname = new URL(path, 'https://api.ride-on.test').pathname;
      const contract = (Object.values(libraryRoutes) as RouteConfig[]).find(
        (route) =>
          route.method.toUpperCase() === method &&
          new RegExp(`^${route.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(
            pathname,
          ),
      );
      const expected = contract?.responses[response.status];
      const media =
        expected && 'content' in expected
          ? expected.content?.['application/json']
          : undefined;
      const schema = media && 'schema' in media ? media.schema : undefined;
      if (schema && 'parse' in schema)
        schema.parse(await response.clone().json());
      return response;
    },
    dispose,
  };
};
export type Harness = Awaited<ReturnType<typeof createHarness>>;
