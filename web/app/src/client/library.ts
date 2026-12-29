import type { PlanUpdate, RoutePlan } from '@ride-on/core/types';
import type { components } from '../../../../api/contracts/client';
import type { LibraryGeometry, Line } from '../geometry.ts';
import { cached, saveHeights, saveLines } from './geometry-cache.ts';
import type { Plan } from './plans.ts';

export type LibraryRoute = Pick<
  components['schemas']['RouteSummary'],
  | 'id'
  | 'name'
  | 'version'
  | 'distanceM'
  | 'ascentM'
  | 'geometryStatus'
  | 'createdAt'
  | 'source'
> & {
  surfaceSummary: Pick<
    components['schemas']['SurfaceSummary'],
    'unpavedFraction'
  > | null;
};
export type Selection = Pick<
  components['schemas']['SelectionResponse']['selection'],
  'version' | 'routeIds'
>;
/** From `GET /weather-providers`, which the API's contract doesn't list. */
export type Provider = {
  id: string;
  name: string;
  configured: boolean;
  attribution: { text: string; url: string }[];
};
export type Library = {
  routes: LibraryRoute[];
  /** Shortlisted route ids, in the rider's order. */
  shortlist: string[];
  /** The selection's version, for the next write's `expectedVersion`. */
  version: number;
  /** Each route's line by route id. */
  lines: Map<string, Line>;
  /** 100 evenly spaced heights by route id. Null: there are none. Missing: not asked for yet. */
  heights: Map<string, number[] | null>;
};

// Each geometry request stays well under the BFF's 100-route cap and a sensible URL length.
const chunk = 50;

/** A BFF call. SPEC §7.8: an expired session goes back to sign-in, which says so, then here. */
export const api = async (path: string, init: RequestInit = {}) => {
  const response = await fetch(path, init);
  if (response.status === 401)
    location.assign(
      `/sign-in?expired=1&next=${encodeURIComponent(location.pathname + location.search)}`,
    );
  return response;
};

export const get = async <T>(path: string, signal?: AbortSignal) => {
  const response = await api(path, { signal });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as T;
};

export const loadPlans = async () =>
  (await get<{ plans: RoutePlan[] }>('/api/route-plans')).plans;

/** Plans a ride for a day and a window, or takes its plan away. The last change wins. */
export const savePlan = async (id: string, plan: Plan | null) => {
  const response = await api(
    `/api/route-plans/${id}`,
    plan
      ? {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            date: plan.date,
            window: plan.window,
          } satisfies PlanUpdate),
        }
      : { method: 'DELETE' },
  );
  if (!response.ok) throw new Error(`route-plans answered ${response.status}`);
};

/** Deletes a route for good. A 404 counts: another device got there first. */
export const deleteRoute = async (id: string) => {
  const response = await api(`/api/routes/${id}`, { method: 'DELETE' });
  if (!response.ok && response.status !== 404)
    throw new Error(`routes answered ${response.status}`);
};

export const loadProviders = async () =>
  (await get<{ providers: Provider[] }>('/api/weather-providers')).providers;

const allRoutes = async (signal?: AbortSignal) => {
  const routes: LibraryRoute[] = [];
  let cursor: string | null = null;
  do {
    const page: { routes: LibraryRoute[]; nextCursor: string | null } =
      await get(
        `/api/routes?limit=100${cursor ? `&cursor=${cursor}` : ''}`,
        signal,
      );
    routes.push(...page.routes);
    cursor = page.nextCursor;
  } while (cursor);
  return routes;
};

export const keyOf = ({ id, version }: LibraryRoute) => `${id}@${version}`;
const byId = <T>(entries: Iterable<[string, T]>) =>
  new Map(
    [...entries].map(([key, value]) => [
      key.slice(0, key.lastIndexOf('@')),
      value,
    ]),
  );

/** A library with only the lines and heights that are already in the browser. */
export const cachedLibrary = async (
  routes: LibraryRoute[],
  selection: Selection,
  sweep = false,
): Promise<Library> => {
  const saved = await cached(routes.map(keyOf), sweep).catch(() => ({
    lines: new Map<string, Line>(),
    heights: new Map<string, number[]>(),
  }));
  const ids = new Set(routes.map((route) => route.id));
  return {
    routes,
    shortlist: selection.routeIds.filter((id) => ids.has(id)),
    version: selection.version,
    lines: byId(saved.lines),
    heights: byId(saved.heights),
  };
};

/** A library without the routes that have been deleted. */
export const without = (library: Library, gone: Set<string>): Library => {
  const kept = <T>(entries: Map<string, T>) =>
    new Map([...entries].filter(([id]) => !gone.has(id)));
  return {
    ...library,
    routes: library.routes.filter(({ id }) => !gone.has(id)),
    shortlist: library.shortlist.filter((id) => !gone.has(id)),
    lines: kept(library.lines),
    heights: kept(library.heights),
  };
};

/** The rider's library, shortlist and lines: cached lines first, the rest from the BFF. */
export const loadLibrary = async (signal?: AbortSignal): Promise<Library> => {
  const [routes, { selection }] = await Promise.all([
    allRoutes(signal),
    get<{ selection: Selection }>('/api/route-selection', signal),
  ]);
  const library = await cachedLibrary(routes, selection, true);
  const missing = routes.filter(
    (route) =>
      route.geometryStatus === 'available' && !library.lines.has(route.id),
  );
  const fetched = new Map<string, Line>();
  await Promise.all(
    Array.from({ length: Math.ceil(missing.length / chunk) }, async (_, i) => {
      const ids = missing
        .slice(i * chunk, (i + 1) * chunk)
        .map((route) => route.id);
      const { features }: LibraryGeometry = await get(
        `/api/library-geometry?ids=${ids.join(',')}`,
        signal,
      );
      for (const feature of features)
        fetched.set(feature.id, feature.geometry.coordinates);
    }),
  );
  if (fetched.size) await saveLines(fetched).catch(() => {});
  return {
    ...library,
    lines: new Map([...library.lines, ...byId(fetched)]),
  };
};

/** A route's heights, kept in the browser once they're in. Null when it has none, which can change. */
export const loadHeights = async (route: LibraryRoute) => {
  if (route.geometryStatus !== 'available') return null;
  const { elevation } = await get<components['schemas']['RouteElevation']>(
    `/api/routes/${route.id}/elevation`,
  );
  if (!elevation) return null;
  await saveHeights(keyOf(route), elevation.heightsM).catch(() => {});
  return elevation.heightsM;
};

/** The date the rider last rode a route, if they have. */
export const loadLastRidden = async (routeId: string) => {
  const response = await api('/api/rides/summaries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routeIds: [routeId] }),
  });
  if (!response.ok) throw new Error(`summaries answered ${response.status}`);
  const { summaries } = (await response.json()) as {
    summaries: { routeId: string; lastRiddenOn: string | null }[];
  };
  return summaries.find((s) => s.routeId === routeId)?.lastRiddenOn ?? null;
};
