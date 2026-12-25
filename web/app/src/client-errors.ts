import { challengeFor } from './session.ts';

const MAX_BYTES = 10_000;

/** Bounded, without coordinates, a URL's query or hash, or quoted text (a parse error quotes the response). */
const text = (value: unknown, max: number) =>
  typeof value === 'string'
    ? value
        .replace(/(https?:\/\/[^\s?#)]+)[?#][^\s:)]*/g, '$1')
        .replace(/".*"/g, '"…"')
        .replace(/-?\d+\.\d{3,}/g, '…')
        .slice(0, max)
    : null;

/** Logs an uncaught error from the browser (SPEC §11.3), limited per session, or per address when signed out. */
export const clientError = async (
  request: Request,
  token: string | null,
  limiter: RateLimit,
) => {
  const key = token
    ? await challengeFor(token)
    : (request.headers.get('cf-connecting-ip') ?? 'local');
  if (!(await limiter.limit({ key })).success)
    return new Response(null, { status: 429 });
  const length = Number(request.headers.get('Content-Length') ?? Number.NaN);
  if (!(length <= MAX_BYTES)) return new Response(null, { status: 413 });
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== 'object' || body === null)
    return new Response(null, { status: 400 });
  const { message, stack, path, release } = body as Record<string, unknown>;
  console.error(
    JSON.stringify({
      event: 'client_error',
      message: text(message, 500),
      stack: text(stack, 4000),
      path: text(path, 200)?.replace(/[?#].*/, '') ?? null,
      release: text(release, 40),
      userAgent: text(request.headers.get('User-Agent'), 300),
    }),
  );
  return new Response(null, { status: 204 });
};
