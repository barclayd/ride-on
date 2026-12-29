import { AppError } from '../errors.ts';
import { importSource } from '../worker/wasm.ts';
import { routeSchema } from './model.ts';
import {
  type RouteSource,
  type RouteSourceProvider,
  routeSourceSchema,
} from './sources.ts';
import type { RouteRecord, RouteStore } from './store.ts';
import {
  bindSurfaceEvidence,
  type SurfaceInput,
  sameSurfaceEvidence,
} from './surface.ts';

const conflict = () =>
  new AppError(
    409,
    'ROUTE_VERSION_CONFLICT',
    'This source route already exists or has changed. Read GET /routes filtered by its source and retry with the current version.',
  );

const services = {
  routeSourceSchema,
  routeSchema,
  bindSurfaceEvidence,
  sameSurfaceEvidence,
  conflict,
};
export const importSourceRoute = async (
  input: {
    ownerId: string;
    source: RouteSource;
    gpx: string;
    surface?: SurfaceInput;
    name?: string;
    expectedVersion?: number;
    importedAt: string;
  },
  provider: RouteSourceProvider,
  store: Pick<RouteStore, 'findSource' | 'createImported' | 'replaceImported'>,
): Promise<{
  outcome: 'created' | 'updated' | 'unchanged';
  record: RouteRecord;
}> => {
  return importSource(input, provider, store, services);
};
