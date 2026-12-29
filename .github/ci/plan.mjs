import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const integration = 'api/integration/';
const map = 'apple/Packages/Features/Sources/SharedUI/CycleMap/';
const fixtures = 'apple/Packages/Infrastructure/Tests/NetworkingTests/Fixtures/';

// Only narrow Worker scenarios for isolated endpoints and inputs. Unknown
// source, shared helpers and migrations all exercise the complete Worker.
const scenarios = [
  [/^api\/integration\/api-helpers\.ts$/, ['api', 'api-errors']],
  [/^api\/integration\/apple-weather-helpers\.ts$/, ['apple-weather', 'apple-roads', 'apple-temperature']],
  [/^api\/integration\/fixed-departure-helpers\.ts$/, ['fixed-departure', 'fixed-alerts']],
  [/^api\/integration\/tracking-helpers\.ts$/, ['tracking', 'tracking-races']],
  [/^api\/integration\/monitoring-helpers\.ts$/, [
    'monitoring', 'monitoring-browser', 'monitoring-delivery', 'monitoring-devices', 'monitoring-pause', 'monitoring-switches',
  ]],
  [/^api\/src\/agents\//, ['agent-api', 'key-requests', 'mcp']],
  [/^api\/src\/mcp\//, ['mcp', 'agent-api']],
  [/^api\/src\/strava\//, ['strava', 'strava-imports', 'imports-selection']],
  [/^api\/src\/monitoring\/browser-page\.ts$/, ['monitoring-browser']],
  [/^api\/scripts\/(agent-keys|pair-agent-key)\.ts$/, ['agent-api', 'key-requests']],
  [/^api\/scripts\/replay-mcp\.ts$/, ['mcp']],
  [/^evaluation\/sunshine-profile-v4\.json$/, ['api', 'apple-weather', 'users-windows']],
];

function affectedSuites(files, full) {
  const suites = readdirSync(integration).filter((file) => file.endsWith('.test.ts'));
  if (!suites.length) throw new Error('No Worker integration tests found');
  if (full) return suites;
  const selected = new Set();
  for (const file of files) {
    if (file.startsWith(integration) && file.endsWith('.test.ts')) {
      selected.add(file.slice(integration.length));
      continue;
    }
    const match = scenarios.find(([pattern]) => pattern.test(file));
    if (match) {
      for (const suite of match[1]) selected.add(suite + '.test.ts');
    } else if (/^api\/(src|integration|migrations|test\/fixtures)\//.test(file)) {
      return suites;
    }
  }
  // A deleted or renamed scenario must not silently disable coverage.
  if ([...selected].some((file) => !suites.includes(file))) return suites;
  return [...selected];
}

// Give the longest suites first pick. Unknown files start at the median
// duration until the next full run is used to update the timings.
const timings = JSON.parse(readFileSync(new URL('./timings.json', import.meta.url), 'utf8'));
const ordered = Object.values(timings).sort((a, b) => a - b);
const typical = ordered[Math.floor(ordered.length / 2)] ?? 1;

function shards(files) {
  const groups = Array.from({ length: Math.min(12, files.length) }, () => ({
    seconds: 0,
    files: [],
  }));
  const estimates = files.map((file) => ({
    file,
    seconds: timings[file.slice(0, -'.test.ts'.length)] ?? typical,
  }));
  for (const { file, seconds } of estimates.sort((a, b) => b.seconds - a.seconds)) {
    const group = groups.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
    group.files.push('integration/' + file);
    group.seconds += seconds;
  }
  return groups.map((group, index) => ({ shard: index + 1, files: JSON.stringify(group.files) }));
}

export function plan(paths, manual = false) {
  const files = paths.filter((path) => !path.endsWith('.md') && !path.startsWith('extension/store/'));
  const touches = (...prefixes) => files.some((file) => prefixes.some((prefix) => file.startsWith(prefix)));
  const workflow = (name) => files.includes('.github/workflows/' + name + '.yml');
  const all = manual || workflow('ci') || touches('.github/ci/', '.github/actions/setup/');
  const config = (dir) =>
    ['package.json', 'bun.lock', 'tsconfig.json'].some((name) => files.includes(dir + name));
  const client = files.includes('api/contracts/client.d.ts');
  const assets = touches(map);

  const workerConfig = all || workflow('worker-deploy') || config('api/') || touches('api/rust/');
  const database = touches('api/migrations/');
  const api = workerConfig || touches('api/src/');
  const contracts = api || touches('api/contracts/', 'api/scripts/contracts.ts', fixtures);
  const workerBuild = api || touches('api/wrangler.jsonc');
  const unit =
    api ||
    database ||
    touches(
      'api/test/',
      'api/contracts/fixtures/',
      'api/scripts/ground-calibration/',
      'evaluation/era5/validation.json',
      'evaluation/comfort-profile-v2.json',
      'evaluation/sunshine-profile-v3.json',
      'evaluation/sunshine-profile-v4.json',
    );
  // Bun follows imports, but cannot see SQL and JSON loaded via the filesystem.
  const fullUnit =
    workerConfig ||
    database ||
    touches(
      'api/contracts/fixtures/',
      'api/src/climate/era5-sunshine.json',
      'api/src/climate/sunshine.json',
      'evaluation/',
    );

  // The clients share a workspace. Bun's changed-test graph stops at
  // node_modules, so a core edit must include both clients' unit suites.
  const workspace = all || files.includes('bun.lock') || files.includes('package.json');
  const core = workspace || config('packages/core/') || touches('packages/core/src/');
  const webConfig = core || workflow('web-deploy') || config('web/app/');
  const webCode = webConfig || files.some((f) => f.startsWith('web/app/src/') && !f.endsWith('.test.ts'));
  const icons = touches('extension/public/icon/32.png', 'extension/public/icon/128.png');
  const webBuild =
    webCode ||
    assets ||
    icons ||
    touches('web/app/build.ts', 'web/app/public/', 'web/app/wrangler.jsonc', 'web/design-system/tokens.css');
  const landingBuild =
    all ||
    workflow('landing') ||
    config('landing/') ||
    assets ||
    touches(
      'landing/src/',
      'landing/public/',
      'landing/scripts/copy-map.ts',
      'landing/astro.config.',
      'landing/wrangler.',
      'landing/e2e/',
      'landing/playwright.config.',
    );

  const extensionConfig =
    workspace || workflow('extension') || config('extension/') || touches('extension/wxt.config.');
  const safari =
    extensionConfig || touches('.github/actions/safari/', 'extension/safari/', 'apple/app/RideOn.icon/');
  const extension =
    core ||
    extensionConfig ||
    touches('extension/entrypoints/', 'extension/lib/', 'extension/ui/', 'extension/public/');
  const browserPage = touches('api/src/monitoring/browser-page.ts');
  const e2e = extension || touches('extension/e2e/', 'extension/playwright.config.');

  return {
    worker: workerBuild || contracts || unit || touches('api/integration/', 'api/scripts/', 'api/biome.'),
    contracts,
    unit,
    fullUnit,
    workerBuild,
    integration: shards(affectedSuites(files, workerConfig)),
    core: core || client || touches('packages/core/'),
    web: webBuild || client || touches('web/app/src/', 'web/app/scripts/', 'web/app/biome.'),
    webUnit: webConfig || touches('web/app/src/'),
    webConfig,
    webBuild,
    maps: all || assets || touches('maps/style/'),
    landing: landingBuild || touches('landing/scripts/', 'landing/biome.'),
    landingBuild,
    extension: extension || client || e2e || touches('extension/unit/', 'extension/biome.'),
    extensionUnit: extension || touches('extension/unit/'),
    fullExtensionUnit: core || extensionConfig,
    safariBundle: extension && !safari,
    safari,
    extensionConfig,
    e2e: e2e ? 'full' : browserPage ? 'notification' : false,
    release: workerBuild || database || webBuild || landingBuild || extension || safari,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  // Compare the tested merge tree to its first parent. This covers the entire
  // PR, including both sides of renames, without fetching its history.
  const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const paths = manual
    ? []
    : git('diff', '--name-only', '-z', '--no-renames', 'HEAD^1', 'HEAD').split('\0').filter(Boolean);
  const checks = plan(paths, manual);
  console.log(checks);
  if (!manual && checks.release) {
    const base = git('rev-parse', 'HEAD^1').trim();
    const tree = git('rev-parse', 'HEAD^{tree}').trim();
    writeFileSync('checks.json', JSON.stringify(checks, null, 2));
    appendFileSync(process.env.GITHUB_OUTPUT, 'tree=' + base + '-' + tree + '\n');
  }
  appendFileSync(process.env.GITHUB_OUTPUT, 'plan=' + JSON.stringify(checks) + '\n');
}
