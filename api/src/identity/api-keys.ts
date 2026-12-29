import { z } from 'zod';
import { agentScopes } from './mcp.ts';

export type KeyRecord = {
  id: string;
  name: string;
  prefix: string;
  scopes: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
};
export const keyMetadata = (row: KeyRecord) => ({
  id: row.id,
  name: row.name,
  prefix: row.prefix,
  scopes: JSON.parse(row.scopes) as string[],
  createdAt: new Date(row.created_at).toISOString(),
  expiresAt: new Date(row.expires_at).toISOString(),
  revokedAt:
    row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  lastUsedAt:
    row.last_used_at === null ? null : new Date(row.last_used_at).toISOString(),
});
export const hashKey = async (token: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
    ),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
export const createKeySchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  scopes: z
    .array(z.enum(agentScopes))
    .min(1)
    .max(agentScopes.length)
    .refine(
      (scopes) => new Set(scopes).size === scopes.length,
      'Scopes must be unique.',
    ),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});
export const listKeysSchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.uuid().optional(),
});
