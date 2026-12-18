// "Prefer dry roads" (handoff v12): the rain chip's surface water wording and the rain panel's
// surface water section. Pure, like rain.ts. The score already counts it; never deduct here.
import type { RoadCondition, RoadConditions } from '../lib/types';
import type { Rain } from './rain';

const DRY_SHARE = 0.1; // under this share of the cycling distance, with no long run, mostly dry
const DRY_RUN_M = 3000;
const MOST_SHARE = 0.8; // surface water on most of the route
const FIRST_SHARE = 0.8; // a run from the start holding this much of it is "the first n km"
const TOUCHING_M = 0.5;

export type RoadSegment = { kind: 'water' | 'dry'; fromM: number; toM: number };
export type Roads = {
  water: boolean; // the headline is about surface water: amber, not green
  headline: string;
  sentence: string | null;
  label: string;
  // Percent of the route: unknown stretches and gaps draw nothing, never dry.
  segments: { kind: RoadSegment['kind']; left: number; width: number }[];
};

const isWater = (c: RoadCondition) => c === 'wet' || c === 'damp';

// Wet and damp are both surface water, so touching runs of either merge into one.
export const roadSegments = (stretches: RoadConditions['stretches']) => {
  const out: RoadSegment[] = [];
  for (const s of (stretches ?? []).toSorted((a, b) => a.fromM - b.fromM)) {
    if (s.condition === 'unknown' || s.toM <= s.fromM) continue;
    const kind = isWater(s.condition) ? 'water' : 'dry';
    const last = out.at(-1);
    if (last && last.kind === kind && s.fromM <= last.toM + TOUCHING_M)
      last.toM = Math.max(last.toM, s.toM);
    else out.push({ kind, fromM: s.fromM, toM: s.toM });
  }
  return out;
};

const nearest = (n: number, step: number) =>
  Math.max(step, Math.round(n / step) * step);

export const roadHeadline = (rc: RoadConditions) => {
  const water = rc.distanceM.wet + rc.distanceM.damp;
  const share = rc.cyclingM ? water / rc.cyclingM : 0;
  const runs = roadSegments(rc.stretches).filter((s) => s.kind === 'water');
  const longest = Math.max(0, ...runs.map((r) => r.toM - r.fromM));
  if (share < DRY_SHARE && longest <= DRY_RUN_M)
    return {
      water: false,
      text:
        rc.status === 'partial'
          ? 'Mostly dry roads'
          : 'Mostly dry roads throughout',
    };
  if (share >= MOST_SHARE)
    return { water: true, text: 'Surface water on most of the route' };
  const start = Math.min(...(rc.stretches ?? []).map((s) => s.fromM));
  const first = runs[0];
  if (
    first &&
    first.fromM <= start + TOUCHING_M &&
    first.toM - first.fromM >= FIRST_SHARE * water
  )
    return {
      water: true,
      text: `Surface water for the first ${nearest(first.toM / 1000, 5)} km`,
    };
  return {
    water: true,
    text: `Surface water on about ${nearest(share * 100, 10)}% of the route`,
  };
};

const shown = (rc: RoadConditions | null | undefined): rc is RoadConditions =>
  rc?.status === 'estimated' || rc?.status === 'partial';

// The rain panel's section, for a rider who prefers dry roads; null shows nothing, no placeholder.
export const roadsPanel = (
  rc: RoadConditions | null | undefined,
  metres: number,
): Roads | null => {
  if (!shown(rc)) return null;
  const { water, text } = roadHeadline(rc);
  const mm = Math.round(rc.meanRainLast24hMm ?? 0);
  const segments = roadSegments(rc.stretches);
  const length = Math.max(metres, ...segments.map((s) => s.toM));
  return {
    water,
    headline: text,
    sentence: mm >= 1 ? `After ${mm} mm of rain in the last day.` : null,
    label: `${text}, from start to finish`,
    segments: length
      ? segments.map((s) => ({
          kind: s.kind,
          left: (s.fromM / length) * 100,
          width: ((s.toM - s.fromM) / length) * 100,
        }))
      : [],
  };
};

// Version B: "Surface water" only when it lowered the score and no rain is expected anyway.
export const rainChip = (
  rain: Rain,
  prefer: boolean,
  rc: RoadConditions | null | undefined,
  open: boolean,
) => {
  const water =
    prefer &&
    !rain.wet &&
    shown(rc) &&
    rc.scoringApplied &&
    roadHeadline(rc).water;
  const text = water ? 'Surface water' : rain.text;
  return {
    text,
    water,
    label: prefer
      ? `${text}. ${open ? 'Hide' : 'Show'} rain and surface water along the ride`
      : rain.label,
  };
};
