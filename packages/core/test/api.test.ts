import { afterEach, expect, spyOn, test } from 'bun:test';
import contract from '../../../api/contracts/openapi.json';
import { ApiError, createApi, productionApiUrl } from '../src/api';

const fetched = spyOn(globalThis, 'fetch');
afterEach(() => fetched.mockReset());
const answer = (res: Response) =>
  fetched.mockImplementation((async () => res) as unknown as typeof fetch);
const client = (token: string | null = 'old') => {
  const saved: string[] = [];
  const api = createApi({
    baseUrl: 'https://api.test',
    getToken: async () => token,
    setToken: async (t) => saved.push(t),
  });
  return { api, saved };
};
const sent = () => {
  const [url, init] = fetched.mock.calls[0] ?? [];
  return {
    url,
    method: init?.method,
    body: init?.body,
    headers: init?.headers,
  };
};

test('production clients use the server published in OpenAPI', () => {
  expect(contract.servers[0]?.url).toBe(productionApiUrl);
});

test('a read carries the token, and a refreshed one is kept', async () => {
  answer(Response.json({ ok: 1 }, { headers: { 'set-auth-token': 'new' } }));
  const { api, saved } = client();
  expect(await api<{ ok: number }>('/routes')).toEqual({ ok: 1 });
  expect(sent()).toEqual({
    url: 'https://api.test/routes',
    method: 'GET',
    body: undefined,
    headers: { authorization: 'Bearer old' },
  });
  expect(saved).toEqual(['new']);
});

test('a body posts as JSON, and signed-out calls send no token', async () => {
  answer(new Response(null, { status: 204 }));
  expect(await client().api('/x', { body: { a: 1 }, auth: false })).toBeNull();
  expect(sent()).toEqual({
    url: 'https://api.test/x',
    method: 'POST',
    body: '{"a":1}',
    headers: { 'content-type': 'application/json' },
  });
});

test("a failure carries the API's code and message, else the status", async () => {
  const failure = (res: Response) => {
    answer(res);
    return client(null)
      .api('/x')
      .catch((e: unknown) => e);
  };
  const nested = await failure(
    Response.json({ error: { code: 'NOPE', message: 'No' } }, { status: 409 }),
  );
  expect(nested).toBeInstanceOf(ApiError);
  expect(nested).toMatchObject({ status: 409, code: 'NOPE', message: 'No' });
  expect(
    await failure(Response.json({ code: 'FLAT' }, { status: 400 })),
  ).toMatchObject({ code: 'FLAT' });
  expect(
    await failure(
      new Response('<html>', { status: 502, statusText: 'Bad Gateway' }),
    ),
  ).toMatchObject({ status: 502, code: 'HTTP_502', message: 'Bad Gateway' });
});
