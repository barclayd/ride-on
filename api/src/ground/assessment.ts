import type { Route } from '../routes/model.ts';
import { groundDistances } from '../worker/wasm.ts';
import { DAY, dateKey, dayStart, HOUR, hourFloor } from './contracts.ts';
import { routeExposure } from './spatial.ts';
import {
  CONDITIONS,
  estimateGround,
  type GroundEvidence,
  materialFor,
  WETNESS_MODEL,
  wetnessTimeline,
} from './wetness.ts';

export const MAX_ASSESSMENT_SECTIONS = 12_000;
export const finishTime = (route: Route, departure: number, speedKph: number) =>
  departure + (route.distanceM / (speedKph * 1000)) * HOUR;

export const assessmentWindowError = (
  routes: readonly Route[],
  departure: number,
  speedKph: number,
  issuedAt: number,
) => {
  if (departure < issuedAt)
    return 'Ground assessments require a present or future departure; historical replay is not supported.';
  const lastHour = dayStart(dateKey(issuedAt)) + 7 * DAY - HOUR;
  if (routes.some((route) => finishTime(route, departure, speedKph) > lastHour))
    return 'All rides must finish within the available seven-calendar-day ground forecast window (ending at 23:00 UTC).';
  if (
    routes.reduce(
      (sum, route) => sum + routeExposure(route, false).sections.length,
      0,
    ) > MAX_ASSESSMENT_SECTIONS
  )
    return 'This assessment exceeds 12000 ground sections. Request fewer routes.';
  return null;
};

/** Constant-speed midpoint arrival, matching weather ranking's timing model. */
export const assessGround = (
  routes: readonly Route[],
  evidence: GroundEvidence,
  departure: number,
  speedKph: number,
  issuedAt: number,
) => {
  const through = hourFloor(
    Math.max(...routes.map((route) => finishTime(route, departure, speedKph))),
  );
  const timelines = new Map(
    evidence.cells.map((cell) => [
      cell.id,
      wetnessTimeline(cell, issuedAt, through),
    ]),
  );
  return {
    schemaVersion: 1,
    experimental: true,
    scoringApplied: false,
    modelVersion: WETNESS_MODEL.version,
    calibrationStatus: 'uncalibrated',
    issuedAt: new Date(issuedAt).toISOString(),
    departureAt: new Date(departure).toISOString(),
    averageSpeedKph: speedKph,
    timing: {
      method: 'constant-speed-section-midpoint',
      accumulationCutoff: 'last-completed-hour-before-arrival',
      partialHourIncluded: false,
      breaksIncluded: false,
    },
    source: evidence.source,
    requestGrid: evidence.requestGrid,
    cellCoverage: evidence.coverage,
    usage: evidence.usage,
    // Retain evidence provenance without returning the full hourly payload again.
    cells: evidence.cells.map(
      ({ hours: _hours, history: _history, ...cell }) => cell,
    ),
    routes: routes.map((route) => {
      const exposure = routeExposure(route, false);
      // One buffer keeps the distance calculations independent of display fields.
      const distances = new Float64Array(exposure.sections.length * 6);
      const sections = exposure.sections.map((section, index) => {
        const arrival =
          departure +
          ((section.fromM + section.toM) / 2 / (speedKph * 1000)) * HOUR;
        const cutoff = hourFloor(arrival);
        const snapshot = timelines.get(section.cellId)?.get(cutoff);
        const material = materialFor(section.surface);
        const estimate = estimateGround(snapshot, material);
        const offset = index * 6;
        distances[offset] = section.fromM;
        distances[offset + 1] = section.toM;
        distances[offset + 2] =
          (material === 'unresolved' ? 1 : 0) |
          (estimate.status === 'freeze-thaw-uncertain' ? 2 : 0) |
          (!timelines.has(section.cellId) ? 4 : 0);
        distances[offset + 3] = estimate.range
          ? CONDITIONS.indexOf(estimate.range.lower)
          : -1;
        distances[offset + 4] = estimate.condition
          ? CONDITIONS.indexOf(estimate.condition)
          : -1;
        distances[offset + 5] = estimate.range
          ? CONDITIONS.indexOf(estimate.range.upper)
          : -1;
        return {
          ...section,
          material,
          arrivalAt: new Date(arrival).toISOString(),
          evidenceThrough: new Date(cutoff).toISOString(),
          unassessedMinutesBeforeArrival:
            Math.round(((arrival - cutoff) / 60_000) * 10) / 10,
          weatherCoverage: snapshot
            ? {
                expectedHours: snapshot.expectedHours,
                completeHours: snapshot.completeHours,
                forecastHours: snapshot.forecastHours,
                staleHours: snapshot.staleHours,
              }
            : null,
          ...estimate,
        };
      });
      const totals = groundDistances(distances);
      const exposureM = totals[0] as number;
      const estimatedM = totals[1] as number;
      return {
        routeId: route.id,
        sourceHash: route.sourceHash,
        finishAt: new Date(
          finishTime(route, departure, speedKph),
        ).toISOString(),
        status: exposureM ? 'experimental' : 'not-applicable',
        confidence: !exposureM
          ? 'not-applicable'
          : estimatedM
            ? 'low'
            : 'unknown',
        coverage: {
          routeDistanceM: route.distanceM,
          exposureM,
          estimatedM,
          unknownM: exposureM - estimatedM,
          excludedPavedOrNonCyclingM: route.distanceM - exposureM,
          unresolvedMaterialM: totals[2] as number,
          freezeThawUncertainM: totals[3] as number,
          omittedCellM: totals[4] as number,
          estimatedFractionOfExposure: exposureM
            ? estimatedM / exposureM
            : null,
        },
        estimatedDistanceM: Object.fromEntries(
          CONDITIONS.map((condition, i) => [
            condition,
            totals[5 + i] as number,
          ]),
        ),
        muddyOrDifficultM: {
          lowerScenario: totals[9] as number,
          centralScenario: totals[10] as number,
          upperScenario: totals[11] as number,
        },
        longestEstimatedMuddyStretch: totals[14]
          ? {
              fromM: totals[12] as number,
              toM: totals[13] as number,
              distanceM: totals[14] as number,
            }
          : null,
        sections,
      };
    }),
  };
};
