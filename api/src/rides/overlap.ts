import { Temporal } from '@js-temporal/polyfill';
import type { Route } from '../routes/model.ts';
import { historyCoverage } from '../worker/wasm.ts';
import type { HistoryEntry, HistorySnapshot } from './store.ts';

export const MATCHER_VERSION = 'path-overlap-v1';
export const MAX_PENALTY_POINTS = 10;
export type RecentRidesPreference = {
  mode: 'neutral' | 'prefer-variety';
  lookbackDays: number;
};
type Group = { length: number; hashes: string[] };
type Coverage = { groups: Group[]; length: number };
export type HistoryEvidence = {
  status: 'disabled' | 'no_recent_history' | 'assessed' | 'unavailable';
  matchedDistanceM: number | null;
  overlapFraction: number | null;
  recencyWeightedOverlapFraction: number | null;
  penaltyPoints: number;
  lookbackDays: number;
  mostRecentRiddenOn: string | null;
  reasonCode: string | null;
};
const age = (entry: HistoryEntry, departure: string) => {
  const day = Temporal.Instant.from(departure)
    .toZonedDateTimeISO(entry.timeZone)
    .toPlainDate();
  return Temporal.PlainDate.from(entry.riddenOn).until(day).days;
};
export type HistoryAssessment = ReturnType<typeof prepareHistory>;
export const prepareHistory = (
  routes: readonly Route[],
  preference: RecentRidesPreference,
  snapshot: HistorySnapshot | null,
  earliestDeparture: string,
  latestDeparture: string,
) => {
  const metadata = {
    revision: snapshot?.revision ?? null,
    matcherVersion: MATCHER_VERSION,
    reasonCode: null as string | null,
    affectedRouteIds: [] as string[],
    affectedRideIds: [] as string[],
  };
  const relevant = (snapshot?.entries ?? []).filter(
    (entry) =>
      age(entry, latestDeparture) >= 0 &&
      age(entry, earliestDeparture) < preference.lookbackDays,
  );
  let status: HistoryEvidence['status'] =
    preference.mode === 'neutral'
      ? 'disabled'
      : relevant.length
        ? 'assessed'
        : 'no_recent_history';
  const coverages = new Map<string, Coverage>();
  const entriesByHash = new Map<string, HistoryEntry[]>();
  for (const entry of relevant) {
    const existing = entriesByHash.get(entry.sourceHash);
    if (existing) existing.push(entry);
    else entriesByHash.set(entry.sourceHash, [entry]);
  }
  const zones = [...new Set(relevant.map((entry) => entry.timeZone))];
  if (
    preference.mode !== 'neutral' &&
    (!snapshot || snapshot.limited || zones.length > 16)
  ) {
    status = 'unavailable';
    metadata.reasonCode = snapshot
      ? 'history_assessment_limit'
      : 'history_not_loaded';
  } else if (status === 'assessed') {
    metadata.affectedRouteIds = routes
      .filter((r) => !r.geometry)
      .map((r) => r.id);
    metadata.affectedRideIds = relevant
      .filter((r) => !snapshot?.geometries.has(r.sourceHash))
      .map((r) => r.id);
    if (metadata.affectedRouteIds.length || metadata.affectedRideIds.length) {
      status = 'unavailable';
      metadata.reasonCode = 'history_geometry_unavailable';
    } else {
      try {
        const history = [...entriesByHash.keys()].map((hash) => ({
          hash,
          geometry: snapshot?.geometries.get(hash),
        }));
        const coverage: Coverage[] = historyCoverage(history, [...routes]);
        for (const [i, route] of routes.entries()) {
          const result = coverage[i];
          if (!result) throw new Error('history_geometry_unavailable');
          coverages.set(route.id, result);
        }
      } catch (error) {
        status = 'unavailable';
        metadata.reasonCode =
          error instanceof Error && error.message === 'history_assessment_limit'
            ? error.message
            : 'history_geometry_unavailable';
        coverages.clear();
      }
    }
  }
  // Geometry is evaluated once for the comparison. Dates only change recency.
  const memo = new Map<string, HistoryEvidence>();
  const departureDays = new Map<
    string,
    { key: string; dates: Map<string, Temporal.PlainDate> }
  >();
  const weightsByDay = new Map<
    string,
    Map<string, { weight: number; date: string | null }>
  >();
  const assess = (routeId: string, departure: string): HistoryEvidence => {
    if (status !== 'assessed')
      return {
        status,
        matchedDistanceM: status === 'unavailable' ? null : 0,
        overlapFraction: status === 'unavailable' ? null : 0,
        recencyWeightedOverlapFraction: status === 'unavailable' ? null : 0,
        penaltyPoints: 0,
        lookbackDays: preference.lookbackDays,
        mostRecentRiddenOn: null,
        reasonCode: metadata.reasonCode,
      };
    let day = departureDays.get(departure);
    if (!day) {
      const instant = Temporal.Instant.from(departure);
      const dates = new Map(
        zones.map((zone) => [
          zone,
          instant.toZonedDateTimeISO(zone).toPlainDate(),
        ]),
      );
      day = { key: [...dates.values()].join(','), dates };
      departureDays.set(departure, day);
    }
    const key = `${routeId}:${day.key}`;
    const cached = memo.get(key);
    if (cached) return cached;
    let weights = weightsByDay.get(day.key);
    if (!weights) {
      weights = new Map();
      for (const [hash, entries] of entriesByHash) {
        let weight = 0;
        let date: string | null = null;
        for (const entry of entries) {
          const localDay = day.dates.get(entry.timeZone);
          if (!localDay) throw new Error('Missing history time zone');
          const days = Temporal.PlainDate.from(entry.riddenOn).until(
            localDay,
          ).days;
          const recency =
            days < 0 ? 0 : Math.max(0, 1 - days / preference.lookbackDays);
          if (recency > weight) {
            weight = recency;
            date = entry.riddenOn;
          }
        }
        weights.set(hash, { weight, date });
      }
      weightsByDay.set(day.key, weights);
    }
    const active = [...weights.values()].some((w) => w.weight > 0);
    let matched = 0;
    let weighted = 0;
    let recent: string | null = null;
    const coverage = coverages.get(routeId);
    for (const group of coverage?.groups ?? []) {
      let weight = 0;
      for (const hash of group.hashes) {
        const w = weights.get(hash);
        if (w && w.weight > 0) {
          weight = Math.max(weight, w.weight);
          if (w.date && (!recent || w.date > recent)) recent = w.date;
        }
      }
      if (weight > 0) matched += group.length;
      weighted += group.length * weight;
    }
    const effective =
      status === 'assessed' && !active ? 'no_recent_history' : status;
    const fraction = coverage ? Math.min(1, weighted / coverage.length) : 0;
    const result: HistoryEvidence = {
      status: effective,
      matchedDistanceM: matched,
      overlapFraction: coverage ? Math.min(1, matched / coverage.length) : 0,
      recencyWeightedOverlapFraction: fraction,
      penaltyPoints: fraction * MAX_PENALTY_POINTS,
      lookbackDays: preference.lookbackDays,
      mostRecentRiddenOn: recent,
      reasonCode: metadata.reasonCode,
    };
    memo.set(key, result);
    return result;
  };
  return { ...metadata, status, assess };
};
