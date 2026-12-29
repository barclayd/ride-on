import { loadSelection, updateSelection } from '../worker/wasm.ts';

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
  get: async (owner) => selectionSchema.parse(await loadSelection(db, owner)),
  update: (owner, selection, expected) =>
    updateSelection(db, owner, selection, expected),
});
