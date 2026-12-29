import { expect, test } from 'bun:test';
import { queue, scheduled } from '../src/worker/wasm.ts';

test('the scheduler passes the original time and bindings to each service', async () => {
  const env = { ROUTES_DB: {} };
  const calls: string[] = [];
  await scheduled(
    {
      dispatchMonitoring: (bindings: unknown) => {
        expect(bindings).toBe(env);
        calls.push('monitor');
      },
      cleanStravaFlows: (db: unknown) => {
        expect(db).toBe(env.ROUTES_DB);
        calls.push('cleanup');
      },
      dispatchImports: (bindings: unknown) => {
        expect(bindings).toBe(env);
        calls.push('imports');
      },
      drainRideWeather: (bindings: unknown, at: Date) => {
        expect(bindings).toBe(env);
        expect(at.getTime()).toBe(123456);
        calls.push('weather');
      },
    },
    env,
    123456,
  );
  expect(calls.sort()).toEqual(['cleanup', 'imports', 'monitor', 'weather']);
});

test('a failed message retries on its own and leaves the rest of the batch usable', async () => {
  const acked: string[] = [];
  const retried: string[] = [];
  const messages = ['import', 'failed', 'monitor'].map((body) => ({
    body,
    ack: () => acked.push(body),
    retry: ({ delaySeconds }: { delaySeconds: number }) =>
      retried.push(`${body}:${delaySeconds}`),
  }));
  const monitored: string[] = [];
  await queue(
    {
      consumeStravaMessage: async (body: string) => {
        if (body === 'failed') throw new Error('temporary failure');
        return body === 'import';
      },
      consumeMonitoring: async (batch: { messages: typeof messages }) => {
        for (const message of batch.messages) {
          monitored.push(message.body);
          message.ack();
        }
      },
    },
    {},
    { messages },
  );
  expect(monitored).toEqual(['monitor']);
  expect(acked).toEqual(['import', 'monitor']);
  expect(retried).toEqual(['failed:900']);
});
