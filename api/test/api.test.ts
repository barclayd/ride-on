import { expect, test } from 'bun:test';
import { createApp } from '../src/index.ts';
import { ALGORITHM_VERSION } from '../src/recommendations/engine.ts';
import type { Env } from '../src/types.ts';
import { API_VERSION } from '../src/version.ts';

const env = {} as Env;
test('health identifies the deployed build without authentication or weather calls', async () => {
  const app = createApp({
    recordRecommendation: async () => null,
    log: false,
  });
  expect(API_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}(?:\.(?:[2-9]|[1-9]\d+))?$/);
  expect(new Date(API_VERSION.slice(0, 10)).toISOString().slice(0, 10)).toBe(
    API_VERSION.slice(0, 10),
  );
  for (const tag of [undefined, '', 'synthetic-commit-sha']) {
    const response = await app.request('/health', {}, {
      ...(tag === undefined
        ? {}
        : {
            CF_VERSION_METADATA: {
              id: 'synthetic-worker-version',
              tag,
              timestamp: '2026-10-11T00:00:00.000Z',
            },
          }),
    } as Env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect((await response.json()) as Record<string, unknown>).toEqual({
      ok: true,
      version: API_VERSION,
      algorithmVersion: ALGORITHM_VERSION,
      revision: tag || null,
    });
  }
});

test('the app association is public', async () => {
  const app = createApp({ log: false });
  const association = await app.request(
    '/.well-known/apple-app-site-association',
    {},
    env,
  );
  expect(association.status).toBe(200);
  expect(association.headers.get('Content-Type')).toContain('application/json');
  expect((await association.json()) as unknown).toEqual({
    webcredentials: { apps: ['R2GGK3VN2C.com.danbarclay.rideon'] },
  });
});
