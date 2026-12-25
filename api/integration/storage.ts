import { rmSync } from 'node:fs';
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

export const storage = {
  name: 'ride-on-integration',
  compatibilityDate: '2026-10-09',
  d1Databases: ['ROUTES_DB'],
  kvNamespaces: ['WEATHER_CACHE'],
  cf: {},
};

// Only the setup process writes this directory. Close workerd before copying
// its storage, and seed user sessions only in the private per-test copies.
const migrate = async () => {
  const { unstable_splitSqlQuery } = await import('wrangler');
  const root = await mkdtemp(join(tmpdir(), 'ride-on-test-'));
  process.once('exit', () => rmSync(root, { recursive: true, force: true }));
  const schema = join(root, 'schema');
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      ...storage,
      resourcePersistencePath: schema,
      modules: true,
      script: 'export default {}',
    }),
  );
  try {
    const db = await runtime.getD1Database('ROUTES_DB');
    const migrations = new URL('../migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).sort()) {
      if (!file.endsWith('.sql')) continue;
      const statements = unstable_splitSqlQuery(
        await readFile(new URL(file, migrations), 'utf8'),
      );
      await db.batch(statements.map((sql) => db.prepare(sql)));
    }
  } finally {
    await runtime.dispose();
  }
  return root;
};

// CI uses Node's global setup to share one schema across all files in a shard.
// Direct node --test invocations and local scripts can also run independently.
export async function globalSetup() {
  process.env.RIDE_ON_TEST_ROOT = await migrate();
}

let local: Promise<string> | undefined;
export async function freshStorage() {
  local ??= process.env.RIDE_ON_TEST_ROOT
    ? Promise.resolve(process.env.RIDE_ON_TEST_ROOT)
    : migrate();
  const root = await local;
  const path = await mkdtemp(join(root, 'case-'));
  const remove = () => rm(path, { recursive: true, force: true });
  try {
    await cp(join(root, 'schema'), path, { recursive: true });
    return { path, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
