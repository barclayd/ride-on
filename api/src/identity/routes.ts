import { z } from 'zod';
export const copySessionHeaders = (from: Headers, to: Headers) => {
  for (const cookie of from.getSetCookie()) to.append('Set-Cookie', cookie);
  const token = from.get('set-auth-token');
  if (token) to.set('set-auth-token', token);
};

export const socialInput = z.strictObject({
  provider: z.enum(['google', 'apple']),
  callbackURL: z.string().max(2048).optional(),
  errorCallbackURL: z.string().max(2048).optional(),
  newUserCallbackURL: z.string().max(2048).optional(),
  disableRedirect: z.boolean().optional(),
  oauth_query: z.string().max(16_000).optional(),
});
