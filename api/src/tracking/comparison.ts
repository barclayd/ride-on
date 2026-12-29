import { orderDepartures } from '../recommendations/engine.ts';
import { compareTracking as compare } from '../worker/wasm.ts';
import type { Candidate, Snapshot } from './model.ts';

type Failure = Candidate['standards']['failures'][number] & {
  unit: string | null;
};
type Comparison = {
  scoreDeltaFromBaseline: number;
  significantScoreChange: boolean;
  standards: {
    status: Candidate['standards']['status'];
    failures: Failure[];
    newlyFailing: Failure[];
  };
  bestPick: {
    coverage: 'complete' | 'incomplete';
    originallyRecommendedRoute: boolean;
    routeStillRecommended: boolean | null;
    departureStillRecommended: boolean | null;
    lostOriginalBestPick: boolean | null;
    bestKnown: {
      routeId: string;
      departureAt: string;
      score: number;
      recommendationPriority: number;
    };
  };
  contextChanges: string[];
};

export const compareTracking = (
  baseline: Snapshot,
  latest: Snapshot,
): Comparison => {
  // Reuse the same ranking keys and locale tie-break as recommendations.
  const {
    pick,
    context: { best },
  } = latest;
  const winner =
    best &&
    (orderDepartures(best.candidate, pick.candidate) ||
      best.routeId.localeCompare(pick.routeId)) < 0
      ? best
      : pick;
  return compare(baseline, latest, winner);
};
