import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { createHarness, type Harness } from '../integration/harness.ts';
import { baseline } from './baseline.ts';

const source = process.argv[2];
assert(source, 'Supply a copy of the previous api/src directory');
const { documented, existingHandlers } = JSON.parse(
  await readFile('contracts/coverage.json', 'utf8'),
) as { documented: string[]; existingHandlers: string[] };
const paths = [...documented, ...existingHandlers];
// A week-long synthetic session avoids an immediate SDK renewal on separate clocks.
const sessionTime = { start: Date.now(), expires: Date.now() + 7 * 86400000 };
const previous = await createHarness({}, baseline(source), sessionTime);
const current = await createHarness({}, undefined, sessionTime);
const mismatch: string[] = [];
let count = 0;
const standardHeaders = [
  'content-type',
  'cache-control',
  'referrer-policy',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'vary',
  'location',
  'allow',
  'www-authenticate',
  'content-security-policy',
  'x-content-type-options',
  'retry-after',
];
async function read(
  h: Harness,
  path: string,
  init: Parameters<Harness['send']>[1],
) {
  const response = await h.send(path, init);
  const headers = Object.fromEntries(
    standardHeaders.map((name) => [name, response.headers.get(name)]),
  );
  const body = await response.text();
  return {
    status: response.status,
    headers,
    body:
      body && headers['content-type']?.includes('json')
        ? JSON.parse(body)
        : body,
  };
}
async function compare(
  path: string,
  init: Parameters<Harness['send']>[1],
  description: string,
) {
  const [a, b] = await Promise.all([
    read(previous, path, init),
    read(current, path, init),
  ]);
  count++;
  if (!isDeepStrictEqual(a, b)) {
    const changed = standardHeaders.filter(
      (name) => a.headers[name] !== b.headers[name],
    );
    if (!isDeepStrictEqual(a.body, b.body)) changed.push('body');
    mismatch.push(
      `${description} ${init?.method} ${path} ${a.status} → ${b.status} ${changed.join(', ')}`,
    );
  }
}
try {
  for (const spec of paths) {
    const [method, route] = spec.split(' ');
    assert(method && route);
    const path = route.replace(
      /\{[^}]+\}/g,
      'e2610e75-db6f-4a35-a152-c1a108751cba',
    );
    const init = {
      method,
      ...(/^(POST|PATCH|PUT)$/.test(method) ? { body: '{}' } : {}),
    };
    await compare(path, { ...init, token: null }, 'anonymous');
    await compare(path, init, 'session');
    if (init.body) {
      await compare(path, { ...init, body: '{' }, 'invalid JSON');
      await compare(path, { ...init, contentType: 'text/plain' }, 'media type');
    }
  }
  for (const path of [
    '/health',
    '/api/auth/get-session',
    '/users/me',
    '/auth/providers',
    '/mcp',
    '/auth/agents',
    '/routes/unknown/unknown',
    '/not-found',
    '/api/auth/not-found',
  ]) {
    await compare(path, { method: 'HEAD', token: null }, 'head');
    for (const origin of [
      'https://api.ride-on.test',
      'safari-web-extension://local',
      'https://other.test',
    ]) {
      await compare(
        path,
        { method: 'OPTIONS', token: null, headers: { Origin: origin } },
        origin,
      );
      await compare(
        path,
        { method: 'GET', token: null, headers: { Origin: origin } },
        origin,
      );
    }
  }
  for (const [method, path] of [
    ['POST', '/api/auth/sign-in/social'],
    ['GET', '/api/auth/error'],
    ['GET', '/api/auth/get-session'],
    ['POST', '/api/auth/unlink-account'],
    ['GET', '/api/auth/sign-out'],
    ['GET', '/api/auth/list-sessions'],
    ['GET', '/api/auth/unknown'],
    ['POST', '/api/auth/sign-up/email'],
    ['GET', '/api/auth/passkey/list-user-passkeys'],
  ] as const) {
    await compare(
      path,
      { method, token: null, ...(method === 'POST' ? { body: '{}' } : {}) },
      'auth',
    );
  }
  for (const h of [previous, current]) {
    assert.equal(h.handlerErrors.length, 0);
    assert.equal(h.unexpected.length, 0);
  }
  console.log(
    `${count - mismatch.length}/${count} comparisons passed over ${paths.length} operations and edge cases`,
  );
  assert.deepEqual(mismatch, []);
} finally {
  await Promise.all([previous.dispose(), current.dispose()]);
}
