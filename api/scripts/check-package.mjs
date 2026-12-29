// Smoke-test Wrangler’s actual output. The integration harness builds its own bundle.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { freshStorage, storage } from '../integration/storage.ts';

const dir = 'rust/target/package';
const js = readFileSync(`${dir}/index.js`, 'utf8');
const wasm = readdirSync(dir).find(
  (file) => file.endsWith('.wasm') && js.includes(file),
);
assert(wasm);
const files = await freshStorage();
const mf = new Miniflare(
  convertV4MiniflareOptions({
    ...storage,
    resourcePersistencePath: files.path,
    modules: [
      { type: 'ESModule', path: 'index.mjs', contents: js },
      {
        type: 'CompiledWasm',
        path: wasm,
        contents: readFileSync(`${dir}/${wasm}`),
      },
    ],
    compatibilityFlags: ['nodejs_compat'],
    bindings: {
      AUTH_CONFIG_JSON: JSON.stringify({
        secret: 'synthetic-session-secret-for-integration-tests-only',
        baseUrl: 'https://api.ride-on.test',
      }),
    },
    outboundService() {
      throw new Error('no live requests');
    },
  }),
);
try {
  for (const [path, status] of [
    ['/health', 200],
    ['/routes', 401],
    ['/mcp', 401],
    ['/auth/providers', 200],
    ['/auth/agents/page.js', 200],
    ['/api/auth/get-session', 200],
  ]) {
    const response = await mf.dispatchFetch(`https://api.ride-on.test${path}`);
    await response.text();
    assert.equal(response.status, status, path);
  }
} finally {
  await mf.dispose();
  await files.remove();
}
