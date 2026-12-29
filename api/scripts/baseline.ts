// Resolve only the test entry's project imports against a separate copy of
// api/src. Both builds use the same harness, dependencies and database schema.
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';

export function baseline(source: string): { plugins: Plugin[] } {
  return {
    plugins: [
      {
        name: 'reference-api',
        setup(build) {
          build.onResolve({ filter: /^\.\.\/src\// }, ({ importer, path }) => {
            if (importer.endsWith('/integration/worker-entry.ts')) {
              return { path: resolve(source, path.slice('../src/'.length)) };
            }
          });
        },
      },
    ],
  };
}
