import { Temporal } from '@js-temporal/polyfill';
import {
  type AlertTriggers,
  allAlertTriggers,
  FINAL_FORECAST_LOCAL_TIME,
  standardEnabled,
} from '../tracking/alerts.ts';
import { betterDeparture } from '../tracking/departures.ts';
import { digest, type RouteBest, type Snapshot } from '../tracking/model.ts';
import { alertConditions } from './conditions.ts';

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
const keyFor = (pick: RouteBest) =>
  `${pick.routeId}/${pick.candidate.departureAt}`;
export const qualifyingAlternative = (snapshot: Snapshot, at: string) => {
  const { context, pick } = snapshot;
  const best = context.routeBests
    ? context.routeBests.find((r) => r.routeId === pick.routeId)
    : context.best;
  if (
    !context.coverageComplete ||
    !context.weather.refreshAt ||
    context.weather.refreshAt <= at ||
    !best ||
    best.candidate.departureAt <= at ||
    best.routeId !== pick.routeId ||
    !betterDeparture(pick.candidate, best.candidate, at)
  )
    return null;
  return best;
};
export const referenceFor = async (
  snapshot: Snapshot,
  at: string,
): Promise<Reference> => ({
  contextKey: await digest({
    inputs: snapshot.context.inputs,
    pinnedInput: snapshot.context.pinnedInput,
    routes: snapshot.context.routes,
    history: snapshot.context.history,
    algorithm: snapshot.context.algorithmVersion,
    source: snapshot.context.weather.selectedSource,
    routeSources: snapshot.context.weather.routeSources?.map(
      ({ routeId, selectedSource, forecast }) => ({
        routeId,
        selectedSource,
        forecast,
      }),
    ),
  }),
  score: snapshot.pick.candidate.score,
  adaptation: snapshot.pick.candidate.temperatureAssessment?.adaptation?.status,
  roadScoringApplied: snapshot.pick.candidate.roadConditions?.scoringApplied,
  failures: snapshot.pick.candidate.standards.failures
    .map((f) => f.standard)
    .sort(),
  standardsKnown: snapshot.pick.candidate.standards.status !== 'unknown',
  rainLikely: alertConditions(snapshot).rainLikely,
  feelsCold: alertConditions(snapshot).feelsCold,
  alternative: (() => {
    const best = qualifyingAlternative(snapshot, at);
    return best ? keyFor(best) : null;
  })(),
});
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
export const initialState = async (
  baseline: Snapshot,
  createdAt: string,
): Promise<MonitorState> => {
  const reference = await referenceFor(baseline, createdAt);
  return {
    reference,
    observed: { failures: reference.failures, known: reference.standardsKnown },
    pendingBreaches: [],
    lastNotifiedAt: null,
    unavailableSince: null,
    outageNotified: false,
    summaryDone: false,
  };
};
export const decide = async (input: {
  state: MonitorState;
  current: Snapshot | null;
  at: string;
  departure: string;
  createdAt: string;
  timeZone: string;
  lastSuccessAt: string | null;
  staleSince: string | null;
  triggers?: AlertTriggers;
}) => {
  const { current, at, departure, createdAt, timeZone, lastSuccessAt } = input;
  const state = structuredClone(input.state);
  const triggers = input.triggers ?? allAlertTriggers;
  const enabled = (standard: string) => standardEnabled(standard, triggers);
  if (at >= departure) return { state, alert: null };
  const summaryDue = summaryAt(departure, timeZone);
  const summary =
    !state.summaryDone && createdAt <= summaryDue && at >= summaryDue;
  const reasons: string[] = [];
  if (summary) reasons.push('evening_summary');
  const empty: Alert = {
    reasons,
    reference: null,
    score: null,
    scoreDelta: null,
    newlyFailing: [],
    recovered: [],
    remainingFailures: [],
    alternative: null,
    lastSuccessAt,
  };
  if (!current) {
    state.unavailableSince ??=
      input.staleSince && input.staleSince < at ? input.staleSince : at;
    if (
      summary ||
      (!state.outageNotified &&
        Date.parse(departure) - Date.parse(at) <= 24 * 3_600_000 &&
        Date.parse(at) - Date.parse(state.unavailableSince) >= 3_600_000)
    ) {
      reasons.push('unavailable');
      return { state, alert: empty };
    }
    return { state, alert: null };
  }
  const ref = await referenceFor(current, at);
  // A different non-weather context starts a new forecast reference quietly.
  if (ref.contextKey !== state.reference.contextKey) {
    state.reference = ref;
    state.observed = { failures: ref.failures, known: ref.standardsKnown };
    state.pendingBreaches = [];
  }
  const before = state.reference;
  // A change in supplemental weather coverage is not a change in comfort. Keep independent
  // rain, temperature and minimum-standard crossings eligible on this tick.
  if (
    before.roadScoringApplied !== ref.roadScoringApplied ||
    before.adaptation !== ref.adaptation
  ) {
    before.adaptation = ref.adaptation;
    before.roadScoringApplied = ref.roadScoringApplied;
    before.score = ref.score;
    before.alternative = ref.alternative;
  }
  // Disabled reasons follow current evidence quietly without moving the score
  // reference. Unknown evidence never counts as recovery.
  if (ref.standardsKnown) {
    before.failures = [
      ...before.failures.filter(enabled),
      ...ref.failures.filter((standard) => !enabled(standard)),
    ].sort();
  }
  for (const [field, on] of [
    ['rainLikely', triggers.rain],
    ['feelsCold', triggers.cold],
  ] as const) {
    if (!on || before[field] == null || ref[field] === false)
      before[field] = ref[field];
  }
  if (!triggers.betterTime) before.alternative = ref.alternative;
  const delta = Math.round((ref.score - before.score) * 1000) / 1000;
  const crossed = state.observed.known
    ? ref.failures.filter((f) => !state.observed.failures.includes(f))
    : [];
  state.pendingBreaches = [
    ...new Set([...state.pendingBreaches, ...crossed]),
  ].filter((f) => enabled(f) && ref.failures.includes(f));
  state.observed = { failures: ref.failures, known: ref.standardsKnown };
  const newlyFailing = state.pendingBreaches;
  if (!before.standardsKnown && ref.standardsKnown) {
    state.reference.failures = ref.failures;
    state.reference.standardsKnown = true;
  }
  const recovered = ref.standardsKnown
    ? before.failures.filter((f) => enabled(f) && !ref.failures.includes(f))
    : [];
  const gapOpen =
    !state.lastNotifiedAt ||
    Date.parse(at) - Date.parse(state.lastNotifiedAt) >= COOLDOWN_MS;
  const recovery = state.outageNotified;
  state.unavailableSince = null;
  if (recovery) reasons.push('available_again');
  if (newlyFailing.length) reasons.push('minimum_breach');
  const rainLikely =
    triggers.rain && before.rainLikely === false && ref.rainLikely === true;
  const feelsCold =
    triggers.cold && before.feelsCold === false && ref.feelsCold === true;
  if (rainLikely) reasons.push('rain_likely');
  if (feelsCold) reasons.push('feels_cold');
  const canCombine =
    gapOpen ||
    newlyFailing.length > 0 ||
    rainLikely ||
    feelsCold ||
    summary ||
    recovery;
  if (canCombine) {
    if (Math.abs(delta) >= 5)
      reasons.push(delta > 0 ? 'score_improved' : 'score_worsened');
    if (recovered.length) reasons.push('minimum_recovery');
    if (
      triggers.betterTime &&
      ref.alternative &&
      ref.alternative !== before.alternative
    )
      reasons.push('better_option');
  }
  // Remember an option disappearing; if it later becomes useful again, it may alert again.
  if (!ref.alternative) state.reference.alternative = null;
  if (!reasons.length) return { state, alert: null };
  const alternative = qualifyingAlternative(current, at);
  const conditions = alertConditions(current);
  return {
    state,
    alert: {
      ...empty,
      reference: ref,
      score: ref.score,
      scoreDelta: delta,
      newlyFailing,
      recovered,
      remainingFailures: ref.failures.filter(enabled),
      rain: rainLikely ? conditions.rain : null,
      cold: feelsCold ? conditions.cold : null,
      alternative:
        triggers.betterTime && alternative
          ? {
              routeId: alternative.routeId,
              routeName:
                current.context.routes.find((r) => r.id === alternative.routeId)
                  ?.name ?? 'Another route',
              departureAt: alternative.candidate.departureAt,
              score: alternative.candidate.score,
            }
          : null,
    } satisfies Alert,
  };
};
export const acceptAlert = (
  state: MonitorState,
  alert: Alert,
  at: string,
): MonitorState => ({
  ...state,
  reference: alert.reference ?? state.reference,
  pendingBreaches: state.pendingBreaches.filter(
    (f) => !alert.newlyFailing.includes(f),
  ),
  lastNotifiedAt: alert.reference ? at : state.lastNotifiedAt,
  outageNotified: alert.reasons.includes('unavailable')
    ? true
    : alert.reasons.includes('available_again')
      ? false
      : state.outageNotified,
  summaryDone: state.summaryDone || alert.reasons.includes('evening_summary'),
});
