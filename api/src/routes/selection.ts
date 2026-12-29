export {
  type RouteSelection,
  selectedRouteIdsSchema,
  selectionSchema,
  updateSelectionSchema,
} from '../schemas/selection.ts';

import { type RouteSelection, selectionSchema } from '../schemas/selection.ts';
export type RouteSelectionStore = Readonly<{
  get: (ownerId: string) => Promise<RouteSelection>;
  update: (
    ownerId: string,
    selection: RouteSelection,
    expectedVersion: number,
  ) => Promise<boolean>;
}>;

export const createD1RouteSelectionStore = (
  db: D1Database,
): RouteSelectionStore => ({
  get: async (ownerId) => {
    const row = await db
      .prepare('SELECT selection_json FROM route_selections WHERE owner_id = ?')
      .bind(ownerId)
      .first<{ selection_json: string }>();
    return row
      ? selectionSchema.parse(JSON.parse(row.selection_json))
      : { version: 0, routeIds: [], updatedAt: null };
  },
  update: async (ownerId, selection, expectedVersion) => {
    // A library delete can race even the first selection of a route, when no
    // selection version has changed. Check ownership inside the write.
    const allOwned = `NOT EXISTS (
      SELECT 1 FROM json_each(?3, '$.routeIds') r
      WHERE NOT EXISTS (SELECT 1 FROM routes WHERE owner_id = ?1 AND id = r.value)
    )`;
    // RETURNING counts the selection itself, independently of cleanup triggers.
    // D1 meta.changes includes their deletes and is not a reliable CAS result.
    const result =
      expectedVersion === 0
        ? await db
            .prepare(
              `INSERT INTO route_selections (owner_id, version, selection_json)
               SELECT ?1, ?2, ?3 WHERE ${allOwned}
               ON CONFLICT(owner_id) DO NOTHING RETURNING owner_id`,
            )
            .bind(ownerId, selection.version, JSON.stringify(selection))
            .first<{ owner_id: string }>()
        : await db
            .prepare(
              `UPDATE route_selections SET version = ?2, selection_json = ?3
               WHERE owner_id = ?1 AND version = ?4 AND ${allOwned} RETURNING owner_id`,
            )
            .bind(
              ownerId,
              selection.version,
              JSON.stringify(selection),
              expectedVersion,
            )
            .first<{ owner_id: string }>();
    return result !== null;
  },
});
