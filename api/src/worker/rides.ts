import { z } from 'zod';
import type { Session } from '../app.ts';
import {
  experienceInputSchema,
  experienceSchema,
  resolveExperience,
} from '../rides/experience.ts';
import { evidenceSchema } from '../rides/historical-weather.ts';
import { encodeLearningRows, enrichRide } from '../rides/learning-service.ts';
import {
  correctRideSchema,
  createRideSchema,
  publicRide,
  rideDate,
  rideTimeZone,
} from '../rides/store.ts';

export const rideSchemas = {
  createRide: createRideSchema,
  correctRide: correctRideSchema,
  rideExperience: experienceInputSchema,
  rideList: z.strictObject({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    routeId: z.uuid().optional(),
    cursor: z.string().max(512).optional(),
  }),
  rideCursor: z.strictObject({
    date: rideDate,
    id: z.uuid(),
    routeId: z.uuid().nullable(),
  }),
  rideSummaries: z.strictObject({
    routeIds: z
      .array(z.uuid())
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
  learning: z.strictObject({
    expectedVersion: z.number().int().nonnegative(),
    enabled: z.boolean(),
    reset: z.boolean().default(false),
  }),
};
const latestRide = z.object({
  id: z.uuid(),
  riddenOn: rideDate,
  timeZone: rideTimeZone,
  routeVersion: z.number().int().positive(),
});
export function rideServices(c: Session) {
  return {
    rideUUID: () => crypto.randomUUID(),
    rideHash: async (input: string) => {
      const bytes = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(input),
      );
      return Array.from(new Uint8Array(bytes), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
    },
    decodeRideCursor: (s: string): unknown => JSON.parse(atob(s)),
    encodeRideCursor: (data: unknown) => btoa(JSON.stringify(data)),
    // Parse the nested stored JSON against the same schemas as the job workers.
    // Keep bulk conversion on the host so a page needs one Wasm crossing.
    publicRide,
    publicRides: (rows: Parameters<typeof publicRide>[0][]) =>
      rows.map(publicRide),
    publicSummaries: (
      rows: { routeId: string; rideCount: number; latest: string | null }[],
    ) =>
      rows.map((row) => {
        const lastRide = row.latest
          ? latestRide.parse(JSON.parse(row.latest))
          : null;
        return {
          routeId: row.routeId,
          rideCount: row.rideCount,
          lastRiddenOn: lastRide?.riddenOn ?? null,
          lastRide,
        };
      }),
    rideEvidence: (s: string) => evidenceSchema.parse(JSON.parse(s)),
    rideExperience: (s: string) => experienceSchema.parse(JSON.parse(s)),
    resolveExperience,
    encodeLearningRows,
    enrichRide: (owner: string, id: string, at: Date) =>
      c.executionCtx.waitUntil(
        enrichRide(c.env, owner, id, at).catch(() => {}),
      ),
  };
}
