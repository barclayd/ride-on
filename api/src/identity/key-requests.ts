import type { Context } from 'hono';
import { html } from 'hono/html';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import type { Bindings } from '../types.ts';
import { sessionHeaders } from './access.ts';
import { agentPage } from './agent-pages.ts';
import { hashKey } from './api-keys.ts';
import { createIdentity } from './config.ts';
import { scopeDescriptions } from './mcp.ts';

export const requestId = z.string().regex(/^[a-f0-9]{64}$/);
type KeyRequest = {
  id: string;
  key_id: string;
  token_hash: string;
  prefix: string;
  name: string;
  scopes: string;
  expires_in_days: number;
  status: 'pending' | 'approved' | 'denied';
  user_id: string | null;
  expires_at: number;
};
const invalid = () =>
  new AppError(
    400,
    'INVALID_KEY_REQUEST',
    'This setup has expired or is no longer available. Start again from your agent.',
  );
export const comparisonCode = (id: string) =>
  `${id.slice(0, 4)}-${id.slice(4, 8)}`.toUpperCase();
export const proof = async (c: Context<Bindings>) => {
  const token = /^Bearer (ro_agent_[a-f0-9]{64})$/.exec(
    c.req.header('Authorization') ?? '',
  )?.[1];
  if (!token)
    throw new AppError(
      401,
      'SETUP_PROOF_REQUIRED',
      'The requesting computer must provide its setup credential.',
    );
  return {
    hash: await hashKey(token),
    prefix: token.slice(0, 17),
  };
};
const status = (row: KeyRequest) =>
  row.status === 'pending' && row.expires_at <= Date.now()
    ? 'expired'
    : row.status;

export const keyPage = async (
  c: Context<Bindings>,
  id: string,
  row: KeyRequest | null,
) => {
  const footer = html`<p class="muted">Only approve a setup you requested. The agent’s name is supplied by the requesting computer.</p>`;
  if (!row || status(row) === 'expired' || row.status === 'denied')
    return c.html(
      agentPage(
        'key-closed',
        html`<h1>Setup ${row?.status === 'denied' ? 'cancelled' : 'expired'}</h1><p>This request can no longer be approved. Return to your agent to check the setup status.</p>`,
        footer,
      ),
    );
  const identity = createIdentity(c.env);
  const account = await identity.auth.api.getSession({
    headers: sessionHeaders(c.req.raw),
  });
  const fresh =
    account && Date.now() - account.session.createdAt.getTime() <= 600_000;
  const requestInput = html`<input type="hidden" id="key-request" value="${row.id}">`;
  if (!fresh)
    return c.html(
      agentPage(
        'key-sign-in',
        html`${requestInput}<h1>Connect ${row.name}</h1><p>Sign in on this phone to approve access to your Ride On preferences and routes. You won’t need to use your computer.</p><section>${(['apple', 'google'] as const).filter((provider) => identity.config[provider]).map((provider) => html`<button type="button" data-provider="${provider}">Continue with ${provider === 'apple' ? 'Apple' : 'Google'}</button>`)}</section><p class="muted">You’ll review the account and permissions before granting access.</p>`,
        footer,
      ),
    );
  if (row.status === 'approved') {
    if (row.user_id !== account.user.id) throw invalid();
    return c.html(
      agentPage(
        'key-approved',
        html`<h1>Access approved</h1><p>${row.name} can now finish connecting to Ride On on the requesting computer. You can close this tab.</p>`,
        footer,
      ),
    );
  }
  return c.html(
    agentPage(
      'key-consent',
      html`${requestInput}<h1>Allow ${row.name} to use Ride On?</h1><p class="account">Signed in as <strong>${account.user.email}</strong></p><section><h2>Check the setup code</h2><p class="setup-code" id="setup-code">${comparisonCode(id)}</p><p>Check that this matches the code your agent gave you.</p></section><section><h2>Permissions</h2><ul>${(JSON.parse(row.scopes) as string[]).map((scope) => html`<li>${scopeDescriptions[scope]}</li>`)}</ul><p>Access lasts ${row.expires_in_days} days. The key will be held by the requesting computer.</p></section><label><input type="checkbox" id="confirm-setup"> I requested this setup and the code matches</label><p><button class="primary" type="button" id="approve-key" disabled>Allow access</button><button type="button" id="deny-key">Cancel</button></p><p><button type="button" id="switch-key">Use a different account</button></p>`,
      footer,
    ),
  );
};
