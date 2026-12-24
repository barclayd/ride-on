import { expect, test } from 'bun:test';
import { createApp } from '../src/index.ts';
import { ALGORITHM_VERSION } from '../src/recommendations/engine.ts';
import type { Env } from '../src/types.ts';

const env = {} as Env;
test('health identifies the deployed build without authentication or weather calls', async () => {
  const app = createApp({
    recordRecommendation: async () => null,
    log: false,
  });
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
      version: '0.55.0',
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
