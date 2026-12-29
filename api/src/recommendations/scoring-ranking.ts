import {
  compareDepartures,
  rankDepartures,
  rankRoutes,
  standardsOutcome,
} from '../worker/wasm.ts';

// Keep the full evidence, references and display strings in the host. Rust
// works with numeric keys only and returns indices into these same arrays.
const statuses = ['not_configured', 'meets', 'below', 'unknown'] as const;
export const standardName = (id: number) => {
  const value = statuses[id];
  if (!value) throw new Error('Invalid standard status.');
  return value;
};
const outcomes = [
  'not_configured',
  'match_found',
  'unknown',
  'none_meet',
  'no_feasible_departure',
] as const;

type Key = {
  standards: { status: string };
  recommendationPriority: number;
  score: number;
  windAssistance: { potentialPoints: number };
  departureAt: string;
};

export const addRankingKey = (
  keys: number[],
  candidate: Key,
  at = Date.parse(candidate.departureAt),
) => {
  keys.push(
    statuses.indexOf(candidate.standards.status as (typeof statuses)[number]),
    candidate.recommendationPriority,
    candidate.score,
    candidate.windAssistance.potentialPoints,
    at,
  );
};
export const compareKeys = (a: Key, b: Key) => {
  const keys: number[] = [];
  addRankingKey(keys, a);
  addRankingKey(keys, b);
  return compareDepartures(keys);
};

export const indexed = <T>(values: readonly T[], i: number | undefined) => {
  const value = i === undefined ? undefined : values[i];
  if (value === undefined) throw new Error('Invalid ranking index.');
  return value;
};

export const selectDepartures = <
  T extends Key & {
    departureMs: number;
    weatherScore: number;
    maximumPrecipitationRateMmH: number;
  },
>(
  candidates: T[],
  missingElevation: boolean,
  roads: boolean,
) => {
  const keys: number[] = [];
  for (const candidate of candidates) {
    addRankingKey(keys, candidate, candidate.departureMs);
    keys.push(candidate.weatherScore, candidate.maximumPrecipitationRateMmH);
  }
  const order = rankDepartures(keys, missingElevation, roads);
  const partialId = order[1] ?? 0;
  const assessed: T[] = [];
  const drierCandidates: string[] = [];
  for (let i = 2; i < order.length; i++) {
    const candidate = indexed(candidates, order[i]);
    if (i < 2 + candidates.length) assessed.push(candidate);
    else drierCandidates.push(candidate.departureAt);
  }
  return {
    assessed,
    drierCandidates,
    departuresStandardsUnknown: order[0] ?? 0,
    partial: partialId ? indexed(candidates, partialId - 1) : undefined,
  };
};

export const rankedRoutes = <T extends { routeId: string; best: Key | null }>(
  evaluated: readonly T[],
) => {
  // Locale collation belongs to the runtime. Stable Rust ordering uses this
  // order only when every ranking key (including time) is tied.
  const eligible = evaluated
    .filter((r) => r.best)
    .sort((a, b) => a.routeId.localeCompare(b.routeId));
  const keys: number[] = [];
  for (const route of eligible) if (route.best) addRankingKey(keys, route.best);
  return Array.from(rankRoutes(keys), (i) => indexed(eligible, i));
};

export const standardsStatusFor = (
  evaluated: readonly {
    departuresUnknown: number;
    departuresStandardsUnknown: number;
    best: { standards: { status: string } } | null;
  }[],
  configured: boolean,
) => {
  const rows: number[] = [];
  for (const route of evaluated) {
    rows.push(
      route.departuresUnknown,
      route.departuresStandardsUnknown,
      route.best ? Number(route.best.standards.status === 'meets') : -1,
    );
  }
  return indexed(outcomes, standardsOutcome(rows, configured));
};
