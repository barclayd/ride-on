import { z } from 'zod';
export const random = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
export const sha256 = async (value: string) =>
  btoa(
    String.fromCharCode(
      ...new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
      ),
    ),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
export const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const loginStart = z.strictObject({
  provider: z.enum(['google', 'apple']),
  redirectUri: z.string().max(2048),
  codeChallenge: opaque,
  state: z
    .string()
    .min(16)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/),
});
export const exchange = z.strictObject({
  code: opaque,
  codeVerifier: z
    .string()
    .min(43)
    .max(128)
    .regex(/^[A-Za-z0-9._~-]+$/),
  redirectUri: z.string().max(2048),
});
export const browserDone = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ride On</title>
<style>body{font:17px/1.5 system-ui,sans-serif;margin:20vh auto;max-width:28em;padding:0 1.5em;text-align:center}</style>
<h1>Signed in to Ride On</h1>
<p>You can close this tab and go back to the extension.</p>
</html>`;
