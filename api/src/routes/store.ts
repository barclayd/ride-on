import { z } from 'zod';
import {
  createImportedRoute,
  deleteRoute,
  findRouteSource,
  listRoutes,
  loadRoute,
  loadRouteRecords,
  loadRoutes,
  replaceImportedRoute,
  saveRoute,
} from '../worker/wasm.ts';
import { type Route, routeSchema, routeSummary } from './model.ts';
import { type RouteSource, routeSourceSchema } from './sources.ts';

export const routeRecordSchema = z.object({
  route: routeSchema,
  source: routeSourceSchema.nullable(),
  version: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
});
export type RouteRecord = z.infer<typeof routeRecordSchema>;
export const storedRouteSummary = (record: RouteRecord) => ({
  ...routeSummary(record.route),
  source: record.source,
  version: record.version,
  updatedAt: record.updatedAt,
});
export {
  type ListRoutesQuery,
  listRoutesSchema,
} from '../schemas/library-input.ts';

import type { ListRoutesQuery } from '../schemas/library-input.ts';
export type RouteStore = Readonly<{
  save: (ownerId: string, route: Route) => Promise<void>;
  delete: (ownerId: string, id: string, now: string) => Promise<boolean>;
  getRecords?: (
    ownerId: string,
    ids: readonly string[],
  ) => Promise<RouteRecord[]>;
  getMany: (
    ownerId: string,
    ids: readonly string[],
  ) => Promise<readonly Route[]>;
  list: (
    ownerId: string,
    query: ListRoutesQuery,
  ) => Promise<{
    routes: ReturnType<typeof storedRouteSummary>[];
    nextCursor: string | null;
  }>;
  get: (ownerId: string, id: string) => Promise<RouteRecord | null>;
  findSource: (
    ownerId: string,
    source: RouteSource,
  ) => Promise<RouteRecord | null>;
  createImported: (ownerId: string, record: RouteRecord) => Promise<boolean>;
  replaceImported: (
    ownerId: string,
    record: RouteRecord,
    expectedVersion: number,
  ) => Promise<boolean>;
}>;

type Row = {
  route_json: string;
  version: number;
  updated_at: string | null;
  source_provider: string | null;
  source_external_id: string | null;
};

// D1 returns JSON text. Validate the record once here, including its nested
// route, before exposing it to either the Worker or background jobs.
const fromRow = (row: Row): RouteRecord => {
  const route: unknown = JSON.parse(row.route_json);
  return routeRecordSchema.parse({
    route,
    version: row.version,
    updatedAt: row.updated_at ?? (route as Partial<Route> | null)?.createdAt,
    source:
      row.source_provider === null
        ? null
        : {
            providerId: row.source_provider,
            externalId: row.source_external_id,
          },
  });
};
const optionalRow = (row: Row | null) => (row ? fromRow(row) : null);
export const createD1RouteStore = (db: D1Database): RouteStore => ({
  save: (owner, route) => saveRoute(db, owner, route),
  delete: (owner, id, now) => deleteRoute(db, owner, id, now),
  getRecords: async (owner, ids) => {
    const rows: Row[] = await loadRouteRecords(db, owner, [...ids]);
    return rows.map(fromRow);
  },
  getMany: async (owner, ids) => {
    const rows: { route_json: string }[] = await loadRoutes(db, owner, [
      ...ids,
    ]);
    return rows.map((row) => routeSchema.parse(JSON.parse(row.route_json)));
  },
  list: async (owner, query) => {
    const page: { rows: Row[]; nextCursor: string | null } = await listRoutes(
      db,
      owner,
      query,
    );
    return {
      routes: page.rows.map((row) => storedRouteSummary(fromRow(row))),
      nextCursor: page.nextCursor,
    };
  },
  get: async (owner, id) => optionalRow(await loadRoute(db, owner, id)),
  findSource: async (owner, source) =>
    optionalRow(await findRouteSource(db, owner, source)),
  createImported: (owner, record) => createImportedRoute(db, owner, record),
  replaceImported: (owner, record, expected) =>
    replaceImportedRoute(db, owner, record, expected),
});
