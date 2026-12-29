import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { experienceSchema } from './experience.ts';
import { geometrySchema, type RideGeometry } from './geometry.ts';
import { ridePlanSchema } from './plan.ts';

export const rideDate = z.iso.date().refine((value) => {
  try {
    Temporal.PlainDate.from(value);
    return true;
  } catch {
    return false;
  }
}, 'Use a valid calendar date.');
export const rideTimeZone = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      Temporal.Now.zonedDateTimeISO(value);
      return !/^[+-]/.test(value);
    } catch {
      return false;
    }
  }, 'Use an IANA time zone.');
export const createRideSchema = z
  .strictObject({
    routeId: z.uuid(),
    expectedRouteVersion: z.number().int().positive(),
    riddenOn: rideDate,
    timeZone: rideTimeZone,
    plan: ridePlanSchema.nullable().default(null),
    recommendationId: z.uuid().optional(),
  })
  .refine(
    (input) => {
      if (!input.plan) return true;
      try {
        return (
          Temporal.Instant.from(input.plan.departureAt)
            .toZonedDateTimeISO(input.timeZone)
            .toPlainDate()
            .toString() === input.riddenOn
        );
      } catch {
        return false;
      }
    },
    {
      path: ['plan', 'departureAt'],
      message: 'Plan departure must fall on riddenOn in the ride time zone.',
    },
  );
export const correctRideSchema = z.strictObject({
  expectedVersion: z.number().int().positive(),
  riddenOn: rideDate,
  timeZone: rideTimeZone,
});
export const snapshotSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.number().int().positive(),
  distanceM: z.number(),
  ascentM: z.number().nullable(),
});
type RideRow = {
  id: string;
  route_id: string;
  source_hash: string;
  route_snapshot: string;
  ridden_on: string;
  time_zone: string;
  recorded_at: string;
  updated_at: string;
  version: number;
  request_hash: string;
  plan_json: string | null;
  geometry_available: number;
  experience_json: string | null;
  experience_version: number;
  recommendation_id: string | null;
  weather_status?: string | null;
  weather_reason?: string | null;
};
export const publicRide = (row: RideRow) => ({
  id: row.id,
  version: row.version,
  routeId: row.route_id,
  route: snapshotSchema.parse(JSON.parse(row.route_snapshot)),
  riddenOn: row.ridden_on,
  timeZone: row.time_zone,
  recordedAt: row.recorded_at,
  updatedAt: row.updated_at,
  plan: row.plan_json ? ridePlanSchema.parse(JSON.parse(row.plan_json)) : null,
  planSource: row.plan_json ? ('client-supplied' as const) : null,
  recommendationId: row.recommendation_id ?? null,
  experience: row.experience_json
    ? experienceSchema.parse(JSON.parse(row.experience_json))
    : null,
  experienceVersion: row.experience_version ?? 0,
  weatherEnrichment: {
    status: row.weather_status ?? 'not-requested',
    reason: row.weather_reason ?? null,
  },
  source: { type: 'manual' as const },
  geometryBasis: 'assumed-saved-route' as const,
  geometryStatus: row.geometry_available ? 'available' : 'unavailable',
});

export type HistoryEntry = {
  id: string;
  sourceHash: string;
  riddenOn: string;
  timeZone: string;
};
export type HistorySnapshot = {
  revision: number;
  entries: HistoryEntry[];
  geometries: Map<string, RideGeometry>;
  limited: boolean;
};
export const readHistory = async (
  db: D1Database,
  owner: string,
  since: string,
  until: string,
): Promise<HistorySnapshot> => {
  const scope = 'owner_id = ? AND ridden_on >= ? AND ridden_on <= ?';
  const results = await db.batch<Record<string, unknown>>([
    db
      .prepare('SELECT revision FROM ride_history_revisions WHERE owner_id = ?')
      .bind(owner),
    db
      .prepare(
        `SELECT id, source_hash, ridden_on, time_zone FROM rides WHERE ${scope} ORDER BY ridden_on DESC, id LIMIT 1001`,
      )
      .bind(owner, since, until),
    db
      .prepare(`WITH relevant AS (
      SELECT g.source_hash, g.geometry_json FROM ride_geometries g
      WHERE g.owner_id = ? AND g.source_hash IN (SELECT source_hash FROM rides WHERE ${scope})
    ) SELECT source_hash,
      CASE WHEN (SELECT SUM(length(geometry_json)) FROM relevant) <= 2000000
        AND (SELECT COUNT(*) FROM relevant) <= 128 THEN geometry_json ELSE NULL END AS geometry_json
      FROM relevant LIMIT 129`)
      .bind(owner, owner, since, until),
  ]);
  const rows = results[1]?.results ?? [];
  const geometries = new Map<string, RideGeometry>();
  let limited = rows.length > 1000;
  for (const row of results[2]?.results ?? []) {
    if (typeof row.geometry_json !== 'string') {
      limited = true;
      continue;
    }
    geometries.set(
      String(row.source_hash),
      geometrySchema.parse(JSON.parse(row.geometry_json)),
    );
  }
  return {
    revision: Number(results[0]?.results[0]?.revision ?? 0),
    limited,
    geometries,
    entries: rows.slice(0, 1000).map((row) => ({
      id: String(row.id),
      sourceHash: String(row.source_hash),
      riddenOn: String(row.ridden_on),
      timeZone: String(row.time_zone),
    })),
  };
};
