import { Temporal } from '@js-temporal/polyfill';
import {
  type AlertTriggers,
  FINAL_FORECAST_LOCAL_TIME,
} from '../tracking/alerts.ts';
import { digest, type RouteBest, type Snapshot } from '../tracking/model.ts';
import {
  acceptAlert as accepted,
  qualifyingAlternative as alternative,
  decideAlert,
  initialMonitorState,
  monitorReference,
} from '../worker/wasm.ts';
import { RAIN_WARNING_PROBABILITY } from './conditions.ts';

export const INTERVAL_MS = 15 * 60_000;
export const COOLDOWN_MS = 3 * 3_600_000;
export type Reference = {
  contextKey: string;
  roadScoringApplied?: boolean;
  adaptation?: 'complete' | 'unavailable';
  score: number;
  failures: string[];
  standardsKnown: boolean;
  alternative: string | null;
  // Optional while durable references created before v0.38.0 still exist.
  rainLikely?: boolean | null;
  feelsCold?: boolean | null;
};
export type MonitorState = {
  reference: Reference;
  observed: { failures: string[]; known: boolean };
  pendingBreaches: string[];
  lastNotifiedAt: string | null;
  unavailableSince: string | null;
  outageNotified: boolean;
  summaryDone: boolean;
};
export type Alert = {
  reasons: string[];
  reference: Reference | null;
  score: number | null;
  scoreDelta: number | null;
  newlyFailing: string[];
  recovered: string[];
  remainingFailures: string[];
  alternative: {
    routeId: string;
    routeName: string;
    departureAt: string;
    score: number;
  } | null;
  lastSuccessAt: string | null;
  rain?: { probability: number; at: string } | null;
  cold?: { minimumC: number; limitC: number } | null;
};

// Temporal resolves the previous evening in the rider's zone, including DST.
export const summaryAt = (departure: string, timeZone: string) =>
  Temporal.Instant.from(departure)
    .toZonedDateTimeISO(timeZone)
    .subtract({ days: 1 })
    .with({
      hour: Number(FINAL_FORECAST_LOCAL_TIME.split(':')[0]),
      minute: 0,
      second: 0,
      millisecond: 0,
      microsecond: 0,
      nanosecond: 0,
    })
    .toInstant()
    .toString({ fractionalSecondDigits: 3 });

export const policyServices = {
  summaryAt,
  trackingDigest: digest,
  rainThreshold: RAIN_WARNING_PROBABILITY,
  cooldown: COOLDOWN_MS,
};

export const qualifyingAlternative = (
  snapshot: Snapshot,
  at: string,
): RouteBest | null => alternative(snapshot, at);
export const referenceFor = (
  snapshot: Snapshot,
  at: string,
): Promise<Reference> => monitorReference(policyServices, snapshot, at);
export const initialState = (
  snapshot: Snapshot,
  at: string,
): Promise<MonitorState> => initialMonitorState(policyServices, snapshot, at);

export const decide = (input: {
  state: MonitorState;
  current: Snapshot | null;
  at: string;
  departure: string;
  createdAt: string;
  timeZone: string;
  lastSuccessAt: string | null;
  staleSince: string | null;
  triggers?: AlertTriggers;
}): Promise<{ state: MonitorState; alert: Alert | null }> =>
  decideAlert(policyServices, input);

export const acceptAlert = (
  state: MonitorState,
  alert: Alert,
  at: string,
): MonitorState => accepted(state, alert, at);
