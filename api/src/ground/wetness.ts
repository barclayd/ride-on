import { groundTimeline } from '../worker/wasm.ts';
import { DAY, dayStart, HOUR, hourFloor } from './contracts.ts';
import type { collectGroundEvidence } from './service.ts';

export type GroundEvidence = Awaited<ReturnType<typeof collectGroundEvidence>>;
type EvidenceCell = GroundEvidence['cells'][number];

/** Engineering scenarios for calibration, NOT measured soil parameters. */
export const WETNESS_MODEL = {
  version: 'ground-experimental-v0.1',
  backgroundHours: 28 * 24,
  capacityMm: 60,
  scenarios: {
    lower: { initialMm: 0, drainageHalfLifeHours: 36, et0Factor: 1.2 },
    central: { initialMm: 30, drainageHalfLifeHours: 72, et0Factor: 0.8 },
    upper: { initialMm: 60, drainageHalfLifeHours: 168, et0Factor: 0.4 },
  },
  responseThresholdsMm: {
    granular: [8, 20, 40],
    soft: [3, 10, 25],
  },
  thawLookbackHours: 72,
} as const;
export const CONDITIONS = ['firm', 'soft', 'muddy', 'difficult'] as const;
export type GroundCondition = (typeof CONDITIONS)[number];
export type Material = 'granular' | 'soft' | 'unresolved';
export const materialFor = (surface: string): Material =>
  ['gravel', 'compacted'].includes(surface)
    ? 'granular'
    : ['earth', 'dirt', 'grass'].includes(surface)
      ? 'soft'
      : 'unresolved';

export type WetnessSnapshot = {
  lower: number;
  central: number;
  upper: number;
  expectedHours: number;
  completeHours: number;
  forecastHours: number;
  staleHours: number;
  futureRetrievalHours: number;
  freezing: boolean;
  thawing: boolean;
  snowInWindow: boolean;
};

// Keep the coefficients with the public model description. Compute retention
// once, using the same arithmetic as the stored calibration reports.
const model = new Float64Array([
  WETNESS_MODEL.backgroundHours,
  WETNESS_MODEL.capacityMm,
  WETNESS_MODEL.thawLookbackHours,
  ...Object.values(WETNESS_MODEL.scenarios).flatMap((s) => [
    s.initialMm,
    2 ** (-1 / s.drainageHalfLifeHours),
    s.et0Factor,
  ]),
]);

/** One dense buffer per cell. Index zero is the first completed background
 * hour. A missing hour retains its day flags, never an invented dry reading. */
const buildTimeline = (
  cell: EvidenceCell,
  issuedAt: number,
  through: number,
  evidenceAvailableAt: number,
) => {
  const snapshots = new Map<number, WetnessSnapshot>();
  const base = hourFloor(issuedAt);
  if (through < base) return snapshots;
  const count =
    WETNESS_MODEL.backgroundHours + Math.floor((through - base) / HOUR);
  const start = base - (WETNESS_MODEL.backgroundHours - 1) * HOUR;
  const rows = new Float64Array(count * 3);
  const retrieved = new Uint8Array(count);
  for (const day of cell.days) {
    const index = (dayStart(day.date) - start) / HOUR;
    const flags =
      (day.stale ? 4 : 0) |
      (day.retrievedAt && Date.parse(day.retrievedAt) > evidenceAvailableAt
        ? 8
        : 0);
    for (let i = Math.max(0, index); i < Math.min(count, index + 24); i++) {
      retrieved[i] = Number(!!day.retrievedAt);
      rows[i * 3 + 2] = flags;
    }
  }
  for (const hour of cell.hours) {
    const i = (Date.parse(hour.end) - start) / HOUR;
    if (!retrieved[i]) continue;
    const offset = i * 3;
    const flags = (rows[offset + 2] as number) & 12;
    if (
      hour.rainMm === null ||
      hour.referenceEt0Mm === null ||
      hour.temperatureC === null ||
      hour.snowfallCm === null ||
      hour.precipitationMm === null
    ) {
      rows[offset + 2] = flags;
      continue;
    }
    rows[offset] = hour.rainMm;
    rows[offset + 1] = hour.referenceEt0Mm;
    rows[offset + 2] =
      flags |
      1 |
      (hour.basis === 'forecast' ? 2 : 0) |
      (hour.temperatureC <= 0 ? 16 : 0) |
      (hour.snowfallCm > 0 ? 32 : 0);
  }
  const result = groundTimeline(rows, model);
  for (let i = 0, end = base; i < result.length; i += 11, end += HOUR) {
    snapshots.set(end, {
      lower: result[i] as number,
      central: result[i + 1] as number,
      upper: result[i + 2] as number,
      expectedHours: result[i + 3] as number,
      completeHours: result[i + 4] as number,
      forecastHours: result[i + 5] as number,
      staleHours: result[i + 6] as number,
      futureRetrievalHours: result[i + 7] as number,
      freezing: !!result[i + 8],
      thawing: !!result[i + 9],
      snowInWindow: !!result[i + 10],
    });
  }
  return snapshots;
};

/** Live estimates must use only evidence retrieved by their issue time. */
export const wetnessTimeline = (
  cell: EvidenceCell,
  issuedAt: number,
  through: number,
) => buildTimeline(cell, issuedAt, through, issuedAt);

/** Offline retrospective mechanism check; never a replay of a known forecast. */
export const hindcastWetnessTimeline = (
  cell: EvidenceCell,
  rideStart: number,
  through: number,
  reconstructedAt: number,
) => {
  if (
    ![rideStart, through, reconstructedAt].every(Number.isFinite) ||
    through < hourFloor(rideStart) ||
    through > rideStart + 2 * DAY ||
    reconstructedAt < through
  )
    throw new Error('Invalid hindcast time window.');
  return {
    purpose: 'hindcast' as const,
    historicalForecastValidation: false as const,
    reconstructedAt: new Date(reconstructedAt).toISOString(),
    timeline: buildTimeline(cell, rideStart, through, reconstructedAt),
  };
};

const classify = (
  water: number,
  material: Exclude<Material, 'unresolved'>,
): GroundCondition => {
  const thresholds = WETNESS_MODEL.responseThresholdsMm[material];
  return CONDITIONS[
    thresholds.filter((value) => water >= value).length
  ] as GroundCondition;
};
export type GroundEstimate = {
  status: 'estimated' | 'unknown' | 'freeze-thaw-uncertain';
  condition: GroundCondition | null;
  range: { lower: GroundCondition; upper: GroundCondition } | null;
  wetnessIndex: { lower: number; central: number; upper: number } | null;
  confidence: 'low' | 'unknown';
  reasons: string[];
};

export const estimateGround = (
  snapshot: WetnessSnapshot | undefined,
  material: Material,
): GroundEstimate => {
  const reasons: string[] = ['uncalibrated-model', 'drainage-unmeasured'];
  if (material === 'unresolved') reasons.push('surface-response-unknown');
  const unknown: GroundEstimate = {
    status: 'unknown',
    condition: null,
    range: null,
    wetnessIndex: null,
    confidence: 'unknown',
    reasons,
  };
  if (!snapshot)
    return { ...unknown, reasons: [...reasons, 'cell-or-time-unavailable'] };
  if (snapshot.completeHours !== snapshot.expectedHours)
    reasons.push('incomplete-weather');
  if (snapshot.staleHours) reasons.push('stale-weather');
  if (snapshot.futureRetrievalHours)
    reasons.push('evidence-retrieved-after-assessment');
  if (
    snapshot.completeHours !== snapshot.expectedHours ||
    snapshot.staleHours ||
    snapshot.futureRetrievalHours
  )
    return unknown;
  if (snapshot.forecastHours) reasons.push('includes-forecast');
  if (snapshot.snowInWindow) reasons.push('snowpack-and-melt-unmodelled');
  if (snapshot.freezing) reasons.push('freezing-risk');
  if (snapshot.thawing) reasons.push('thaw-risk');
  // Without snowpack/soil temperatures, neither freezing nor thaw is a firm
  // surface recommendation. Suppress the liquid-only index in these cases.
  if (snapshot.snowInWindow || snapshot.freezing || snapshot.thawing)
    return { ...unknown, status: 'freeze-thaw-uncertain', confidence: 'low' };
  const range = {
    lower: classify(
      snapshot.lower,
      material === 'unresolved' ? 'granular' : material,
    ),
    upper: classify(
      snapshot.upper,
      material === 'unresolved' ? 'soft' : material,
    ),
  };
  if (range.lower !== range.upper) reasons.push('scenario-disagreement');
  const index = (water: number) =>
    Math.round((1000 * water) / WETNESS_MODEL.capacityMm) / 10;
  return {
    status: material === 'unresolved' ? 'unknown' : 'estimated',
    condition:
      material === 'unresolved' ? null : classify(snapshot.central, material),
    range,
    wetnessIndex: {
      lower: index(snapshot.lower),
      central: index(snapshot.central),
      upper: index(snapshot.upper),
    },
    confidence: 'low',
    reasons,
  };
};
