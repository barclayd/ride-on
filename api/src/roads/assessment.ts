import { HOUR, hourFloor } from '../ground/contracts.ts';
import { materialFor } from '../ground/wetness.ts';
import type { Route } from '../routes/model.ts';
import { appleWeatherAttribution } from '../weather/apple-weather.ts';
import {
  ROAD_MODEL,
  type RoadTimeline,
  roadTimeline,
  trialPenalty,
} from './model.ts';
import { planRoadSamples, type RoadSection } from './sampling.ts';
import { loadRoadWeather } from './weather.ts';

const iso = (t: number) => new Date(t).toISOString();
const round = (x: number) => Math.round(x * 100) / 100;
const band = (index: number) =>
  index < 0.04 ? 'weak' : index < 0.13 ? 'moderate' : 'strong';
type Stretch = {
  fromM: number;
  toM: number;
  distanceM: number;
  arrivalAt: string;
};
const distances = () => ({ wet: 0, damp: 0, dry: 0, unknown: 0 });
export const assessRoads = (
  sections: readonly RoadSection[],
  timelines: ReadonlyMap<string, RoadTimeline>,
  departure: number,
  speedKph: number,
  details = false,
) => {
  const arrival = (metres: number) =>
    departure + (metres * HOUR) / (speedKph * 1000);
  const distanceM = distances();
  const bySurface = new Map<string, ReturnType<typeof distances>>();
  const reasons = new Set<string>();
  const parts: {
    fromM: number;
    toM: number;
    surface: string;
    arrivalAt: string;
    evidenceThrough: string;
    condition: string;
    completedDryHours: number | null;
    reason?: string;
    range?: { faster: string; slower: string };
  }[] = [];
  let wetStart = 0,
    wetEnd = -1;
  let longestWetStretch: Stretch | null = null;
  let total = 0,
    unclassified = 0,
    rain = 0,
    drying = 0;
  let minCompletedDryHours = Infinity;
  let first = Infinity,
    last = -Infinity;
  for (const { fromM, toM, cellId, surface } of sections) {
    const metres = toM - fromM;
    const at = arrival((fromM + toM) / 2);
    const cutoff = hourFloor(at);
    first = Math.min(first, cutoff);
    last = Math.max(last, cutoff);
    const reading = cellId ? timelines.get(cellId)?.(surface, at) : undefined;
    const condition = reading?.condition ?? 'unknown';
    const reason = reading
      ? reading.reason
      : cellId
        ? 'weather-unavailable'
        : 'sampling-limit';
    if (reason) reasons.add(reason);
    if (reading?.dew) reasons.add('possible-dew');
    if (surface !== 'paved' && materialFor(surface) === 'unresolved')
      unclassified += metres;
    total += metres;
    distanceM[condition] += metres;
    const group = bySurface.get(surface) ?? distances();
    group[condition] += metres;
    bySurface.set(surface, group);
    if (condition !== 'unknown') {
      minCompletedDryHours = Math.min(
        minCompletedDryHours,
        reading?.completedDryHours ?? Infinity,
      );
      rain += (reading?.rain24hMm ?? 0) * metres;
      drying += (reading?.drying ?? 0) * metres;
    }
    if (condition === 'wet') {
      if (wetEnd !== fromM) wetStart = fromM;
      wetEnd = toM;
      if (!longestWetStretch || wetEnd - wetStart > longestWetStretch.distanceM)
        longestWetStretch = {
          fromM: wetStart,
          toM: wetEnd,
          distanceM: wetEnd - wetStart,
          arrivalAt: iso(arrival(wetStart)),
        };
    } else wetEnd = -1;
    if (details)
      parts.push({
        fromM,
        toM,
        surface,
        arrivalAt: iso(at),
        evidenceThrough: iso(cutoff),
        condition,
        completedDryHours: reading?.completedDryHours ?? null,
        reason,
        range: reading?.range,
      });
  }
  const known = total - distanceM.unknown;
  const complete = total > 0 && !distanceM.unknown;
  const summary = {
    status: !total
      ? 'not-applicable'
      : !known
        ? 'unknown'
        : complete
          ? 'estimated'
          : 'partial',
    condition: !complete
      ? 'unknown'
      : distanceM.wet
        ? 'wet'
        : distanceM.damp
          ? 'damp'
          : 'dry',
    confidence: known ? 'low' : 'unknown',
    cyclingM: total,
    distanceM,
    bySurfaceM: Object.fromEntries(bySurface),
    unresolvedSurfaceM: unclassified,
    estimatedFraction: total ? known / total : null,
    longestWetStretch,
    reasons: [...reasons],
    // Summarise only assessed exposure, never interpret missing data as zero.
    minCompletedDryHours: Number.isFinite(minCompletedDryHours)
      ? minCompletedDryHours
      : null,
    meanRainLast24hMm: known ? round(rain / known) : null,
    drying: known ? band(drying / known) : null,
    evidenceThrough: total ? { earliest: iso(first), latest: iso(last) } : null,
    proposedPenaltyPoints: complete
      ? trialPenalty(
          total,
          distanceM.wet,
          distanceM.damp,
          longestWetStretch?.distanceM ?? 0,
        )
      : null,
  };
  return { summary, sections: parts };
};

type Summary = ReturnType<typeof assessRoads>['summary'];
type DrierStart = {
  departureAt: string;
  wetM: number;
  dampM: number;
  proposedPenaltyPoints: number;
};
export const nextDrier = (
  summary: Summary,
  departure: string,
  eligible: readonly string[],
  read: (at: string) => Summary,
): DrierStart | null => {
  if (!summary.proposedPenaltyPoints) return null;
  for (const at of eligible) {
    if (at <= departure) continue;
    const other = read(at);
    const cost = other.proposedPenaltyPoints;
    if (
      cost !== null &&
      cost < summary.proposedPenaltyPoints &&
      other.distanceM.wet <= summary.distanceM.wet &&
      other.distanceM.wet + other.distanceM.damp / 4 <
        summary.distanceM.wet + summary.distanceM.damp / 4
    )
      return {
        departureAt: at,
        wetM: other.distanceM.wet,
        dampM: other.distanceM.damp,
        proposedPenaltyPoints: cost,
      };
  }
  return null;
};

export const prepareRoads = async (
  routes: readonly Route[],
  speedKph: number,
  options: Parameters<typeof loadRoadWeather>[1],
) => {
  const plan = planRoadSamples(routes);
  const weather = await loadRoadWeather(plan.cells, options);
  const checkedAt = options.now().getTime();
  const timelines = new Map<string, RoadTimeline>();
  let oldest = Infinity,
    expiry = Infinity;
  for (const cell of plan.cells) {
    const evidence = weather.get(cell.id);
    if (!evidence) continue;
    oldest = Math.min(oldest, evidence.retrievedAt);
    expiry = Math.min(expiry, evidence.expiresAt);
    timelines.set(
      cell.id,
      roadTimeline(
        cell,
        evidence,
        options.startedAt,
        Math.min(options.latestArrival + HOUR, options.startedAt + 241 * HOUR),
        checkedAt,
      ),
    );
  }
  const source = {
    providerId: 'apple-weather',
    attribution: appleWeatherAttribution,
    oldestRetrievalAt: Number.isFinite(oldest) ? iso(oldest) : null,
    refreshAt:
      Number.isFinite(expiry) && expiry > checkedAt ? iso(expiry) : null,
  };
  const assess = (id: string, at: string, details = false) =>
    assessRoads(
      plan.sections.get(id) ?? [],
      timelines,
      Date.parse(at),
      speedKph,
      details,
    );
  const metadata = {
    modelVersion: ROAD_MODEL,
    experimental: true,
    scoringApplied: false,
    appliedPenaltyPoints: 0,
    source,
  };
  const summaries = new Map<string, Summary>();
  return {
    refreshAt: source.refreshAt,
    details: (id: string, at: string) => ({
      ...metadata,
      ...assess(id, at, true),
    }),
    lookup: (
      id: string,
      at: string,
      score: number | null,
      eligible: readonly string[],
    ) => {
      const read = (time: string) => {
        const key = id + time;
        const previous = summaries.get(key);
        if (previous) return previous;
        const { summary } = assess(id, time);
        summaries.set(key, summary);
        return summary;
      };
      const summary = read(at);
      return {
        ...metadata,
        ...summary,
        proposedScore:
          summary.proposedPenaltyPoints === null || score === null
            ? null
            : round(Math.max(0, score - summary.proposedPenaltyPoints)),
        nextDrierDeparture: nextDrier(summary, at, eligible, read),
      };
    },
  };
};
export type RoadLookup = Awaited<ReturnType<typeof prepareRoads>>['lookup'];
export type RoadConditions = ReturnType<RoadLookup>;
