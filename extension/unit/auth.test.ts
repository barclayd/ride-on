import { expect, test } from 'bun:test';

// Vite defines this for real builds.
(globalThis as { __API_URL__?: string }).__API_URL__ = 'https://api.example';
const { ownsRedirect, SAFARI_REDIRECT } = await import('../lib/auth');

const done = (query: string) => `${SAFARI_REDIRECT}?${query}`;

test('a done page with our state is our flow', () => {
  expect(ownsRedirect({ state: 's1' }, done('code=c&state=s1'))).toBe(true);
});

test('another copy of the extension, with no flow, leaves the redirect alone', () => {
  expect(ownsRedirect(undefined, done('code=c&state=s1'))).toBe(false);
});

test("a done page from an earlier flow isn't this one", () => {
  expect(ownsRedirect({ state: 's2' }, done('code=c&state=s1'))).toBe(false);
  expect(ownsRedirect({ state: 's2' }, done('code=c'))).toBe(false);
});

test('only the done page counts', () => {
  expect(
    ownsRedirect({ state: 's1' }, 'https://cycle.travel/?code=c&state=s1'),
  ).toBe(false);
});
