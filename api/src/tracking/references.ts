import { issue_references } from '../worker/wasm.ts';
import type { Candidate, Pick, TrackingContext } from './model.ts';

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).byteLength;
const trackingUuid = () => crypto.randomUUID();

export const pickKey = (routeId: string, candidate: Candidate) =>
  `${routeId}:${candidate.departureAt}`;
/** Persist before exposing references. Failure affects tracking availability, never ranking. */
export const issueReferences = (
  db: D1Database,
  owner: string,
  context: TrackingContext,
  picks: readonly Pick[],
): Promise<Map<string, string>> =>
  issue_references(
    { env: { ROUTES_DB: db }, trackingUuid, pickKey, byteLength },
    owner,
    context,
    picks,
  );

export const withReference = <T extends Candidate>(
  candidate: T,
  routeId: string,
  refs: ReadonlyMap<string, string>,
) => ({
  ...candidate,
  recommendationRef: refs.get(pickKey(routeId, candidate)) ?? null,
  trackingAvailability: refs.has(pickKey(routeId, candidate))
    ? ('available' as const)
    : ('unavailable' as const),
});
