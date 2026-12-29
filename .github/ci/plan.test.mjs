import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { plan } from './plan.mjs';

const suites = (checks) => checks.integration.flatMap((group) => JSON.parse(group.files)).sort();
const all = readdirSync('api/integration')
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => 'integration/' + f)
  .sort();

test('documentation, store artwork and unrelated Apple code skip product checks', () => {
  const checks = plan([
    'extension/README.md',
    'extension/store/icon.png',
    'apple/app/App.swift',
    'api/docs/protocol.md',
  ]);
  assert.deepEqual(checks, plan([]));
  assert.ok(Object.values(checks).every((value) => (Array.isArray(value) ? !value.length : !value)));
});

test('manual, shared Worker and migration changes cover each scenario once', () => {
  for (const checks of [
    plan([], true),
    plan(['api/src/new.ts']),
    plan(['api/rust/src/planning.rs']),
    plan(['api/rust/Cargo.lock']),
    plan(['api/integration/harness.ts']),
    plan(['api/migrations/add.sql']),
    plan(['api/bun.lock']),
    plan(['api/test/fixtures/bpf.ts']),
  ]) {
    assert.deepEqual(suites(checks), all);
  }
  assert.ok(plan(['api/migrations/add.sql']).fullUnit);
  const report = plan(['evaluation/era5/validation.json']);
  assert.ok(report.unit && report.fullUnit && !report.integration.length && !report.workerBuild);
});

test('test changes stay local and mixed changes take the union', () => {
  const unit = plan([
    'api/test/gpx.test.ts',
    'extension/unit/format.test.ts',
    'web/app/src/client/view.test.ts',
  ]);
  assert.ok(unit.unit && unit.extensionUnit && unit.webUnit);
  assert.ok(!unit.release && !unit.safari && !unit.contracts);
  assert.deepEqual([unit.integration, unit.e2e], [[], false]);
  const one = plan(['api/integration/api.test.ts']);
  assert.deepEqual(suites(one), ['integration/api.test.ts']);
  assert.ok(one.worker && !one.unit && !one.workerBuild);
  const mixed = plan(['api/src/mcp/server.ts', 'api/integration/api.test.ts']);
  assert.deepEqual(suites(mixed), [
    'integration/agent-api.test.ts',
    'integration/api.test.ts',
    'integration/mcp.test.ts',
  ]);
  assert.deepEqual(suites(plan(['api/src/mcp/server.ts', 'api/src/app.ts'])), all);
});

test('shared contracts, browser page, icons and map assets reach their consumers', () => {
  const types = plan(['api/contracts/client.d.ts']);
  assert.ok(types.contracts && types.web && types.extension && !types.release);
  assert.equal(types.e2e, false);
  assert.ok(
    plan(['apple/Packages/Infrastructure/Tests/NetworkingTests/Fixtures/selection-empty.json']).contracts,
  );
  const page = plan(['api/src/monitoring/browser-page.ts']);
  assert.equal(page.e2e, 'notification');
  assert.deepEqual(suites(page), ['integration/monitoring-browser.test.ts']);
  assert.ok(plan(['extension/public/icon/32.png']).webBuild);
  assert.ok(!plan(['extension/public/icon/16.png']).webBuild);
  const map = plan(['apple/Packages/Features/Sources/SharedUI/CycleMap/style.json']);
  assert.ok(map.maps && map.webBuild && map.landingBuild && !map.webUnit);
});

test('only native and build inputs need macOS', () => {
  const ui = plan(['extension/ui/tokens.css']);
  assert.ok(ui.safariBundle && !ui.safari && ui.e2e === 'full');
  const native = plan(['extension/safari/App/RideOnApp.swift']);
  assert.ok(native.safari && !native.extension && !native.e2e);
  assert.ok(plan(['apple/app/RideOn.icon/icon.json']).safari);
  assert.ok(plan(['extension/wxt.config.ts']).safari);
});

test('core tests stay local, shared code checks both clients without Xcode', () => {
  const tests = plan(['packages/core/test/score.test.ts']);
  assert.ok(tests.core && !tests.web && !tests.extension && !tests.release);
  const code = plan(['packages/core/src/score.ts']);
  assert.ok(code.core && code.webBuild && code.webUnit && code.fullExtensionUnit);
  assert.ok(code.safariBundle && code.e2e === 'full' && !code.safari);
  const lock = plan(['bun.lock']);
  assert.ok(lock.core && lock.webBuild && lock.extension && lock.safari && !lock.worker);
});

test('split suites still follow their shared helpers', () => {
  for (const [helper, pattern] of [
    ['tracking', /^integration\/tracking[.-]/],
    ['monitoring', /^integration\/monitoring[.-]/],
    ['apple-weather', /^integration\/apple-/],
    ['fixed-departure', /^integration\/fixed-/],
    ['api', /^integration\/api[.-]/],
  ]) {
    const checks = plan(['api/integration/' + helper + '-helpers.ts']);
    assert.deepEqual(suites(checks), all.filter((file) => pattern.test(file)));
  }
});
