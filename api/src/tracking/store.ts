import { z } from 'zod';
import { project_tracking } from '../worker/wasm.ts';
import { alertsSchema, readAlerts } from './alerts.ts';
import { compareTracking } from './comparison.ts';
import { capabilities, type Snapshot } from './model.ts';

export const createTrackingSchema = z.strictObject({
  recommendationRef: z.uuid(),
  expectedTrackingVersion: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER - 2),
  replaceTrackedRideId: z.uuid().nullable().default(null),
  alerts: alertsSchema.optional(),
});
export const editTrackingSchema = z.strictObject({
  expectedTrackingVersion: createTrackingSchema.shape.expectedTrackingVersion,
  alerts: alertsSchema,
});
export type TrackingRow = {
  owner_id: string;
  id: string;
  route_id: string;
  departure_at: string;
  finish_at: string;
  time_zone: string;
  created_at: string;
  state: 'active' | 'inactive';
  ended_at: string | null;
  ended_reason: string | null;
  version: number;
  baseline_json: string;
  alerts_json: string;
  latest_id: string | null;
  latest_json: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  refresh_result: string;
  refresh_reason: string | null;
  lease_token: string | null;
  lease_until: string | null;
};
export const activeTracking = (db: D1Database, owner: string, now: string) =>
  db
    .prepare(`SELECT *, NULL AS latest_json FROM tracked_rides
      WHERE owner_id = ? AND state = 'active' AND departure_at > ? AND finish_at > ? LIMIT 1`)
    .bind(owner, now, now)
    .first<TrackingRow>();

type Features = {
  alertTriggers: boolean;
  finalForecastLocalTime: string;
  fixedDeparture: boolean;
  alertEdits: boolean;
  maximumActiveRides: number;
  manualRefresh: boolean;
  automaticChecks: boolean;
  notifications: boolean;
};
type Comparison = ReturnType<typeof compareTracking>;
type PublicRide = {
  id: string;
  routeId: string;
  departureAt: string;
  finishAt: string;
  timeZone: string;
  createdAt: string;
  state: TrackingRow['state'];
  endedAt: string | null;
  endedReason: string | null;
  version: number;
  alerts: ReturnType<typeof readAlerts>;
  baseline: Snapshot;
  latestAssessment: Snapshot | null;
  latestAssessmentKind: 'current' | 'last_known' | null;
  comparison: Comparison | null;
  lastKnownComparison: { asOf: string; comparison: Comparison } | null;
  refresh: {
    result: string;
    reasonCode: string | null;
    lastAttemptAt: string | null;
    lastSuccessfulAssessmentAt: string | null;
    refreshAt: string | null;
    assessmentFreshUntil: string | null;
    closed: boolean;
  };
  capabilities: Features;
};
export const publicTracking = (
  row: TrackingRow,
  now: string,
  features: Features = capabilities,
): PublicRide =>
  project_tracking(
    { trackingJson: JSON, readAlerts, compareTracking },
    row,
    now,
    features,
  );
