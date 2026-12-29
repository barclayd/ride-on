import { geometrySchema } from '../rides/geometry.ts';
import { digest } from '../tracking/model.ts';
import {
  enqueueStrava,
  enqueueStravaPush,
  initializeStrava,
  scheduleStrava,
  stravaRouteSignature,
  stravaSavedRoutes,
} from '../worker/wasm.ts';
import type { Connection, ImportJob, ImportPayload } from './import-model.ts';
import type { MatchRoute } from './matching.ts';

export const jobGuard =
  'EXISTS (SELECT 1 FROM strava_import_jobs WHERE id = ? AND revision = ? AND lease_id = ? AND lease_until > ?)';
export const guardArgs = (job: ImportJob, at: number) =>
  [job.id, job.revision, job.lease_id, at] as const;

type Header = { id: string; name: string; version: number; distance_m: number };
type Geometry = { id: string; geometry: string | null };
export const importStoreBindings = {
  uuid: () => crypto.randomUUID(),
  digest,
  // Validate stored geometry in batches without copying every point through Wasm.
  appendRoutes: (routes: MatchRoute[], headers: Header[], rows: Geometry[]) => {
    const byId = new Map(rows.map((r) => [r.id, r.geometry]));
    for (const row of headers) {
      const raw = byId.get(row.id);
      const parsed = geometrySchema.safeParse(raw ? JSON.parse(raw) : null);
      routes.push({
        version: row.version,
        route: {
          id: row.id,
          name: row.name,
          distanceM: row.distance_m,
          geometry: parsed.success ? parsed.data : null,
        },
      });
    }
  },
};
export const initializeImports = (db: D1Database, c: Connection, at: number) =>
  initializeStrava(db, c, at);
export const scheduleScan = (
  db: D1Database,
  c: Connection,
  after: number,
  before: number,
  at: number,
) => scheduleStrava(db, importStoreBindings, c, after, before, at);
export const enqueueJob = (
  db: D1Database,
  c: Pick<Connection, 'owner_id' | 'generation'>,
  key: string,
  payload: ImportPayload,
  at: number,
  eventTime = 0,
  notifyAt: number | null = null,
): D1PreparedStatement =>
  enqueueStrava(db, c, crypto.randomUUID(), key, payload, at, {
    eventTime,
    notifyAt,
  });
export const loadSavedRoutes = (
  db: D1Database,
  owner: string,
): Promise<{ routes: MatchRoute[]; complete: boolean }> =>
  stravaSavedRoutes(db, importStoreBindings, owner);
export const routeSignature = (
  db: D1Database,
  owner: string,
): Promise<string> => stravaRouteSignature(db, importStoreBindings, owner);
export const enqueuePush = (
  db: D1Database,
  c: Pick<Connection, 'owner_id' | 'generation'>,
  activityId: string,
  at: number,
): D1PreparedStatement =>
  enqueueStravaPush(db, c, crypto.randomUUID(), activityId, at);
