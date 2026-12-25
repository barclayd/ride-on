const MAX = 5;
const sent = new Set<string>();

/** Sends an uncaught error to Workers Logs: each one once, and a few at most, per page load. */
export const report = (error: unknown) => {
  const { message, stack } =
    error instanceof Error ? error : { message: String(error), stack: null };
  if (sent.has(message) || sent.size >= MAX) return;
  sent.add(message);
  fetch('/api/client-errors', {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: message.slice(0, 500),
      stack: stack?.slice(0, 4000),
      path: location.pathname,
      release: process.env.RELEASE,
    }),
  }).catch(() => {});
};
