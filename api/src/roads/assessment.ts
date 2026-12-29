import { HOUR, hourFloor } from '../ground/contracts.ts';
import { materialFor } from '../ground/wetness.ts';
import type { Route } from '../routes/model.ts';
import { appleWeatherAttribution } from '../weather/apple-weather.ts';
import { roadExposure } from '../worker/wasm.ts';
import {
  type Condition,
  ROAD_MODEL,
  type RoadTimeline,
  roadTimeline,
  surfaceShift,
  trialPenalty,
} from './model.ts';
import { planRoadSamples, type RoadSection } from './sampling.ts';
import { loadRoadWeather, ROAD_HISTORY } from './weather.ts';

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
const MAX_STRETCHES = 128;
type RoadStretch = { fromM: number; toM: number; condition: Condition };

// A route-wide event is a run of consecutive wet hours in the assessed
// cells. Use a common departure cutoff so rain mid-ride never enters the copy.
const latestRain = (
  metres: Map<RoadTimeline, number>,
  departure: number,
  known: number,
) => {
  let end: number | null = null;
  let amount = 0;
  const cutoff = hourFloor(departure);
  if (known > 0)
    for (let i = 1; i <= ROAD_HISTORY; i++) {
      const start = cutoff - i * HOUR;
      let rain = 0;
      for (const [timeline, distance] of metres)
        rain += distance * timeline.rainAt(start);
      if (rain > 0) {
        end ??= start + HOUR;
        amount += rain;
      } else if (end !== null) break;
    }
  return {
    lastRainEndedAt: end === null ? null : iso(end),
    lastRainEventMm: end === null ? null : round(amount / known),
  };
};

const distances = () => ({ wet: 0, damp: 0, dry: 0, unknown: 0 });
export const assessRoads = (
  sections: readonly RoadSection[],
  timelines: ReadonlyMap<string, RoadTimeline>,
  departure: number,
  speedKph: number,
  details = false,
  scoringOnly = false,
) => {
  const arrival = (metres: number) =>
    departure + (metres * HOUR) / (speedKph * 1000);
  const distanceM = distances();
  const stretches: RoadStretch[] = [];
  const weights = new Map<RoadTimeline, number>();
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
  let longestWetM = 0;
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
    const timeline = cellId ? timelines.get(cellId) : undefined;
    const reading = timeline?.(surface, at);
    const condition = reading?.condition ?? 'unknown';
    total += metres;
    distanceM[condition] += metres;
    if (condition === 'wet') {
      if (wetEnd !== fromM) wetStart = fromM;
      wetEnd = toM;
      if (wetEnd - wetStart > longestWetM) {
        longestWetM = wetEnd - wetStart;
        if (!scoringOnly)
          longestWetStretch = {
            fromM: wetStart,
            toM: wetEnd,
            distanceM: wetEnd - wetStart,
            arrivalAt: iso(arrival(wetStart)),
          };
      }
    } else wetEnd = -1;
    if (scoringOnly) continue;
    const previous = stretches.at(-1);
    if (previous?.toM === fromM && previous.condition === condition)
      previous.toM = toM;
    else stretches.push({ fromM, toM, condition });
    if (timeline && condition !== 'unknown')
      weights.set(timeline, (weights.get(timeline) ?? 0) + metres);
    const reason = reading
      ? reading.reason
      : cellId
        ? 'weather-unavailable'
        : 'sampling-limit';
    if (reason) reasons.add(reason);
    if (reading?.dew) reasons.add('possible-dew');
    if (surface !== 'paved' && materialFor(surface) === 'unresolved')
      unclassified += metres;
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
  // Keep exact offsets. Dropping small runs leaves gaps, never fabricated
  // surface water, dry distance or connections across transport legs.
  const stretchesTruncated = stretches.length > MAX_STRETCHES;
  if (stretchesTruncated) {
    stretches.sort((a, b) => b.toM - b.fromM - (a.toM - a.fromM));
    stretches.length = MAX_STRETCHES;
    stretches.sort((a, b) => a.fromM - b.fromM);
  }
  const summary = {
    stretches,
    stretchesTruncated,
    ...latestRain(weights, departure, scoringOnly ? 0 : known),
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
      ? trialPenalty(total, distanceM.wet, distanceM.damp, longestWetM)
      : null,
  };
  return { summary, sections: parts };
};

type Summary = ReturnType<typeof assessRoads>['summary'];
type Exposure = Pick<Summary, 'distanceM' | 'proposedPenaltyPoints'>;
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
  read: (at: string) => Exposure,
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
  const assess = (
    id: string,
    at: string,
    details = false,
    scoringOnly = false,
  ) =>
    assessRoads(
      plan.sections.get(id) ?? [],
      timelines,
      Date.parse(at),
      speedKph,
      details,
      scoringOnly,
    );
  const metadata = {
    modelVersion: ROAD_MODEL,
    experimental: true,
    scoringApplied: false,
    appliedPenaltyPoints: 0,
    source,
  };
  // Rank all departures against the same packed conditions. Build detailed
  // sections only for the slots returned to the rider.
  const span = timelines.values().next().value?.codes.length ?? 0;
  const cells = new Uint16Array(span * timelines.size);
  const offsets = new Map<string, number>();
  for (const [id, timeline] of timelines) {
    const offset = offsets.size * span;
    offsets.set(id, offset);
    cells.set(timeline.codes, offset);
  }
  const geometry = new Map<string, Float64Array>();
  const summaries = new Map<string, Exposure>();
  const base = Math.floor(options.startedAt / HOUR);
  const read = (id: string, time: string): Exposure => {
    const key = id + time;
    const cached = summaries.get(key);
    if (cached) return cached;
    let data = geometry.get(id);
    if (!data) {
      const sections = plan.sections.get(id) ?? [];
      data = new Float64Array(sections.length * 5);
      let i = 0;
      for (const { fromM, toM, cellId, surface } of sections) {
        data[i++] = fromM;
        data[i++] = toM;
        data[i++] = (((fromM + toM) / 2) * HOUR) / (speedKph * 1000);
        data[i++] = cellId ? (offsets.get(cellId) ?? -1) : -1;
        data[i++] = surfaceShift(surface);
      }
      geometry.set(id, data);
    }
    const result = roadExposure(data, cells, span, base, Date.parse(time));
    const summary = {
      distanceM: {
        unknown: result[0] as number,
        dry: result[1] as number,
        damp: result[2] as number,
        wet: result[3] as number,
      },
      proposedPenaltyPoints: Number.isFinite(result[4])
        ? (result[4] as number)
        : null,
    };
    summaries.set(key, summary);
    return summary;
  };
  return {
    penalty: (id: string, at: string) => read(id, at).proposedPenaltyPoints,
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
      const { summary } = assess(id, at);
      const penalty = summary.proposedPenaltyPoints;
      const applied = score !== null && penalty !== null;
      const points = applied ? Math.min(score, penalty) : 0;
      return {
        ...metadata,
        ...summary,
        unadjustedScore: score,
        scoringApplied: applied,
        appliedPenaltyPoints: points,
        proposedPenaltyPoints: applied ? points : penalty,
        proposedScore: applied ? round(score - points) : null,
        nextDrierDeparture: nextDrier(summary, at, eligible, (time) =>
          read(id, time),
        ),
      };
    },
  };
};
export type RoadLookup = Pick<
  Awaited<ReturnType<typeof prepareRoads>>,
  'penalty' | 'lookup'
>;
export type RoadConditions = ReturnType<RoadLookup['lookup']>;
