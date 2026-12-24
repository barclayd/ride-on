import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, type Harness } from './harness.ts';

export const integration = (
  name: string,
  run: (harness: Harness) => Promise<void>,
) =>
  test(name, { timeout: 15_000 }, async () => {
    const harness = await createHarness();
    try {
      await run(harness);
    } finally {
      await harness.dispose();
      // Adapter error handling cannot conceal a missing handler or failed assertion.
      assert.deepEqual(harness.unexpected, []);
      assert.deepEqual(harness.handlerErrors, []);
    }
  });
