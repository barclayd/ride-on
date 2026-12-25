import { afterEach, expect, spyOn, test } from 'bun:test';
import { clientError } from './client-errors.ts';

const logged = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => logged.mockClear());

const keys: string[] = [];
const limiter = (success = true): RateLimit => ({
  limit: async ({ key }) => {
    keys.push(key);
    return { success };
  },
});
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('https://app.ride-on.cc/api/client-errors', {
    method: 'POST',
    headers: {
      'Content-Length': String(new TextEncoder().encode(body).length),
      'User-Agent': 'Test browser',
      ...headers,
    },
    body,
  });

test('an error is logged without coordinates, a query, a hash or a name', async () => {
  const response = await clientError(
    post(
      JSON.stringify({
        message: 'Invalid LngLat object: (-1.98912, 54.2919)',
        stack: 'at https://app.ride-on.cc/?day=1#11.01/54.2919/-1.9891:3:7',
        path: '/routes/abc?day=2026-10-27#11.01/54.2919/-1.9891',
        release: '9ef1e70',
        name: 'A route name',
      }),
    ),
    'a-token',
    limiter(),
  );
  expect(response.status).toBe(204);
  expect(logged).toHaveBeenCalledTimes(1);
  expect(JSON.parse(logged.mock.calls[0]?.[0])).toEqual({
    event: 'client_error',
    message: 'Invalid LngLat object: (…, …)',
    stack: 'at https://app.ride-on.cc/:3:7',
    path: '/routes/abc',
    release: '9ef1e70',
    userAgent: 'Test browser',
  });
});

test('a parse error does not carry the response it quotes', async () => {
  const message = `Unexpected token 'D', ..."name":"Dales Loop"... is not valid JSON`;
  await clientError(post(JSON.stringify({ message })), null, limiter());
  expect(JSON.parse(logged.mock.calls[0]?.[0]).message).toBe(
    `Unexpected token 'D', ..."…"... is not valid JSON`,
  );
});

test('the limit is per session, by a hash of its token, or per address', async () => {
  keys.length = 0;
  const from = { 'cf-connecting-ip': '192.0.2.1' };
  await clientError(post('{}', from), 'a-token', limiter());
  await clientError(post('{}', from), null, limiter());
  expect(keys[0]).not.toContain('a-token');
  expect(keys[1]).toBe('192.0.2.1');
});

test('nothing is logged over the limit, too big or malformed', async () => {
  const status = async (request: Request, allowed = true) =>
    (await clientError(request, null, limiter(allowed))).status;
  expect(await status(post('{}'), false)).toBe(429);
  expect(await status(post('{}', { 'Content-Length': '10001' }))).toBe(413);
  expect(await status(post('not json'))).toBe(400);
  expect(await status(post('null'))).toBe(400);
  expect(logged).not.toHaveBeenCalled();
});
