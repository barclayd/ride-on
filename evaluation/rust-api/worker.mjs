// Instrument only the in-memory esbuild bundles. Fail closed if the production
// loop or its call site changes. Each isolate receives one request at a time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function replace(source, anchor, replacement) {
  assert.equal(
    source.split(anchor).length,
    2,
    `Expected one occurrence of ${anchor}`,
  );
  return source.replace(anchor, () => replacement);
}

export function engine(source, mode) {
  assert.match(source, /ALGORITHM_VERSION = 'comfort-v0\.24'/);
  const baseline = mode === 'current';
  if (!baseline) {
    source = `import { batch } from 'bench:batch';
      ${
        mode === 'wasm'
          ? "import module from './batch.wasm'; const wasm = new WebAssembly.Instance(module).exports;"
          : 'const wasm = undefined;'
      }
      ${source}`;
    source = replace(
      source,
      '  details: boolean,',
      '  details: boolean, totals,',
    );
    source = replace(
      source,
      'const assess = (departure: number, details: boolean)',
      'const assess = (departure: number, details: boolean, totals?)',
    );
    source = replace(
      source,
      '        details,\n        roads,',
      '        details, totals,\n        roads,',
    );
    source = replace(
      source,
      '  for (const section of sections) {',
      `  if (totals) {
      [minimum, maximum, maxGust, maxRate, maxProbability, nonWindSum, worstNonWind,
       windSum, coldSum, assistanceSum, tailwind.alignment, tailwind.opposition, tailwind.distance] = totals;
    } else for (const section of sections) {`,
    );
  }
  const original =
    'const candidates = plan.departures.map((t) => assess(t, false));';
  return replace(
    source,
    original,
    `
    const stats = globalThis.stats;
    const before = performance.now();
    ${
      baseline
        ? original
        : `
      const read = batch(plan, sections, input.preferences, wasm);
      const candidates = plan.departures.map((t, i) => assess(t, false, read(i)));`
    }
    stats.search += performance.now() - before;
    stats.departures += candidates.length;
    stats.legs += candidates.length * sections.length;
    if (stats.verify) stats.candidates.push(candidates);
  `,
  );
}

function instrument(source) {
  source = replace(
    source,
    '    return createApp(',
    `
    const stats = globalThis.stats = {
      verify: request.headers.has('x-verify'), candidates: [], batches: [],
      engine: 0, search: 0, kernel: 0, bytes: 0, departures: 0, legs: 0
    };
    const response = await createApp(`,
  );
  return replace(
    source,
    '      context,\n    );\n  },\n};',
    `      context,
    );
    if (!response.ok) return response;
    const {verify, candidates, batches, ...metrics} = stats;
    if (verify) return Response.json({ candidates, batches, data: await response.json() });
    const copy = new Response(response.body, response);
    copy.headers.set('x-benchmark', JSON.stringify(metrics));
    return copy;
  },
};`,
  );
}

export function experiment(mode) {
  const plugin = {
    name: 'rust-comparison',
    setup(build) {
      build.onResolve({ filter: /^bench:batch$/ }, () => ({
        path: fileURLToPath(new URL('batch.mjs', import.meta.url)),
      }));
      build.onResolve({ filter: /^\.\/batch\.wasm$/ }, ({ path }) => ({
        path,
        external: true,
      }));
      const edit = (filter, transform) =>
        build.onLoad({ filter }, ({ path }) => ({
          loader: 'ts',
          contents: transform(readFileSync(path, 'utf8')),
        }));
      edit(/integration\/worker-entry\.ts$/, instrument);
      // Identical IDs across isolated databases also preserve all tie breaks.
      edit(/routes\/gpx\.ts$/, (source) =>
        replace(
          source,
          'const id = crypto.randomUUID();',
          "const id = '00000000-0000-4000-8000-' + embeddedName.split(' ').at(-1).padStart(12, '0');",
        ),
      );
      edit(/recommendations\/engine\.ts$/, (source) => engine(source, mode));
      edit(/recommendations\/service\.ts$/, (source) => {
        source = replace(
          source,
          'const result = recommendRides(',
          'const before = performance.now(); const result = recommendRides(',
        );
        return replace(
          source,
          '        cacheByDay[index],\n      );',
          `        cacheByDay[index],
      );
      globalThis.stats.engine += performance.now() - before;`,
        );
      });
    },
  };
  return {
    plugins: [plugin],
    wasm:
      mode === 'wasm'
        ? readFileSync('target/wasm32-unknown-unknown/release/ride_batch.wasm')
        : undefined,
  };
}
