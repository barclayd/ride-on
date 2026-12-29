import { packCoordinates } from '../rides/geometry.ts';
import type { Route } from '../routes/model.ts';
import { activityCoverage, activityDecision } from '../worker/wasm.ts';
export type MatchRoute = {
  route: Pick<Route, 'id' | 'name' | 'geometry' | 'distanceM'>;
  version: number;
};

import type { Coordinate } from '../weather/contracts.ts';

export const ACTIVITY_MATCHER = 'strava-route-coverage-v3';
export const SUGGEST_COVERAGE = 0.5;
export const AUTO_COVERAGE = 0.9;
export type RouteMatch = {
  routeId: string;
  routeName: string;
  routeVersion: number;
  routeDistanceM: number;
  coverageFraction: number;
  matchedDistanceM: number;
  direction: 'forward' | 'reverse' | 'mixed';
};
export type MatchResult = {
  matcherVersion: typeof ACTIVITY_MATCHER;
  status: 'matched' | 'suggested' | 'unmatched' | 'unavailable';
  reason: string | null;
  primaryRouteId: string | null;
  assessmentComplete: boolean;
  candidates: RouteMatch[];
};
export const decideMatches = (
  candidates: RouteMatch[],
  complete = true,
): MatchResult => {
  const sorted = candidates
    .filter((r) => r.coverageFraction >= SUGGEST_COVERAGE)
    .sort(
      (a, b) =>
        b.coverageFraction - a.coverageFraction ||
        a.routeId.localeCompare(b.routeId),
    );
  return activityDecision(sorted, complete, AUTO_COVERAGE, ACTIVITY_MATCHER);
};
export const matchActivity = (
  points: readonly Coordinate[],
  routes: readonly MatchRoute[],
  assessmentComplete = true,
): MatchResult => {
  if (points.length < 2 || points.length > 100_000)
    return decideMatches([], false);
  const {
    candidates,
    complete,
  }: { candidates: RouteMatch[]; complete: boolean } = activityCoverage(
    packCoordinates(points),
    routes.slice(0, 1000),
    SUGGEST_COVERAGE,
  );
  return decideMatches(
    candidates,
    assessmentComplete && routes.length <= 1000 && complete,
  );
};
