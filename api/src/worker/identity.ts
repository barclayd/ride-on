import { isAPIError } from 'better-auth/api';
import { z } from 'zod';
import { createAgentOperations } from '../agents/service.ts';
import type { Dependencies, Session } from '../app.ts';
import {
  checkCookieOrigin,
  existingOwner,
  requireSession,
  sessionHeaders,
} from '../identity/access.ts';
import {
  agentPageScript,
  connectionsPage,
  consentPage,
  signInPage,
} from '../identity/agent-pages.ts';
import {
  createKeySchema,
  hashKey,
  keyMetadata,
  listKeysSchema,
} from '../identity/api-keys.ts';
import {
  browserDone,
  exchange,
  loginStart,
  opaque,
  random,
  sha256,
} from '../identity/browser.ts';
import { createIdentity, type Identity } from '../identity/config.ts';
import {
  comparisonCode,
  keyPage,
  proof,
  requestId,
} from '../identity/key-requests.ts';
import { agentScopes, scopeDescriptions } from '../identity/mcp.ts';
import { linkedProviders } from '../identity/providers.ts';
import { copySessionHeaders, socialInput } from '../identity/routes.ts';
import { serveMcp } from '../mcp/server.ts';
import { validateInput } from '../request.ts';

export const identitySchemas = {
  socialInput,
  loginStart,
  exchange,
  opaque,
  loginUrl: z.object({ url: z.url() }),
  listKeys: listKeysSchema,
  createKey: createKeySchema,
  keyDecision: z.strictObject({
    requestId,
    userCode: z.string().regex(/^[A-F0-9]{4}-[A-F0-9]{4}$/),
    accept: z.boolean(),
  }),
  requestId,
  keyPoll: z.strictObject({}),
  agentInput: z.unknown(),
  revokeGrant: z.strictObject({ clientId: z.string().min(1).max(2048) }),
};

// One lazy Better Auth instance per request. Keep protocol processing,
// WebAuthn, signed consent, cookies and WebCrypto inside their SDKs.
export function identity(c: Session, dependencies: Dependencies) {
  const raw = c.req.raw;
  let instance: Identity | undefined;
  const sdk = () => (instance ??= createIdentity(c.env));
  return {
    sdk,
    existingOwner,
    linkedProviders,
    agentPageScript,
    browserDone,
    sha256,
    hashKey,
    keyMetadata,
    random,
    comparisonCode,
    generateKey: () =>
      `ro_agent_${Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`,
    newId: () => crypto.randomUUID(),
    proof: () => proof(c),
    signInPage: () => signInPage(c),
    consentPage: () => consentPage(c),
    connectionsPage: () => connectionsPage(c),
    keyPage: (id: string, row: Parameters<typeof keyPage>[2]) =>
      keyPage(c, id, row),
    permissions: (scopes: string) =>
      (JSON.parse(scopes) as string[]).map(
        (scope) => scopeDescriptions[scope] ?? scope,
      ),
    session: async (fresh: boolean, forward: boolean) => {
      const account = await requireSession(raw, sdk(), fresh);
      if (forward) copySessionHeaders(account.headers, c.res.headers);
      return account;
    },
    sessionToken: (token: string) =>
      sdk().auth.api.getSession({
        headers: new Headers({ Authorization: `Bearer ${token}` }),
      }),
    checkOrigin: () => checkCookieOrigin(raw, sdk().config),
    discovery: async () => {
      const response = await sdk().auth.handler(raw);
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      headers.delete('Access-Control-Allow-Credentials');
      return new Response(response.body, { status: response.status, headers });
    },
    vendor: (body?: Uint8Array<ArrayBuffer> | string) =>
      sdk().auth.handler(
        new Request(raw.url, {
          method: raw.method,
          headers: sessionHeaders(raw),
          body,
        }),
      ),
    passkeyOptions: async (response: Response) =>
      new Response(
        JSON.stringify({
          ...((await response.json()) as object),
          userVerification: 'required',
        }),
        { status: response.status, headers: response.headers },
      ),
    startLogin: (callbackURL: string, provider: string) => {
      const identity = sdk();
      const base = identity.config.baseUrl;
      return identity.auth.handler(
        new Request(`${base}/api/auth/sign-in/social`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: base,
            'cf-connecting-ip':
              raw.headers.get('cf-connecting-ip') ?? 'unknown',
          },
          body: JSON.stringify({
            provider,
            disableRedirect: true,
            callbackURL,
          }),
        }),
      );
    },
    loginRedirect: (response: Response, url: string, cookie: string) => {
      const headers = new Headers({ Location: url });
      for (const header of response.headers.getSetCookie())
        headers.append('Set-Cookie', header);
      headers.append('Set-Cookie', cookie);
      return new Response(null, { status: 302, headers });
    },
    destination: (uri: string, code: string, state: string) => {
      const url = new URL(uri);
      url.searchParams.set('code', code);
      url.searchParams.set('state', state);
      return url.href;
    },
    agentOperation: (owner: string, name: string) =>
      createAgentOperations(c.env, owner, raw.signal, dependencies).find(
        (op) => op.name === name,
      ),
    parseAgent: (schema: z.ZodType, input: unknown) =>
      validateInput(schema, input),
    inputError: (e: unknown) => e instanceof z.ZodError,
    agentScopes: agentScopes.join(' '),
    mcpAccess: async () => {
      try {
        return await sdk().auth.api.checkMcpAccess({
          body: {
            authorization: c.req.header('Authorization') ?? '',
            proof: c.req.header('DPoP'),
            method: raw.method,
          },
        });
      } catch (error) {
        if (!isAPIError(error) || error.statusCode >= 500) throw error;
        return null;
      }
    },
    mcp: (owner: string, scopes: string[], resource: string) =>
      serveMcp(c, owner, scopes, resource, dependencies),
  };
}
