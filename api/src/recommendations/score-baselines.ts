import { Temporal } from '@js-temporal/polyfill';
import type { Route } from '../routes/model.ts';
import { saveBaselines } from '../worker/wasm.ts';
import { ALGORITHM_VERSION, climateVersionsFor } from './engine.ts';
import { fingerprint } from './fingerprint.ts';
import type { RecommendationInput } from './input.ts';
import type { DailyResult } from './presentation.ts';

export type PreviousScore = { score: number; generatedAt: string };
type Baseline = PreviousScore & { key: string; routeId: string };
export type ScoreBaselineStore = (
  ownerId: string,
  entries: readonly Baseline[],
  now: Date,
) => Promise<ReadonlyMap<string, PreviousScore>>;

export const createScoreBaselineStore =
  (db: D1Database): ScoreBaselineStore =>
  (owner, entries, now) =>
    saveBaselines(db, owner, [...entries], now.getTime()) as Promise<
      Map<string, PreviousScore>
    >;

/** Enrich only daily best candidates. Alternatives are not comparisons of that
 * day's best score. Multi-day summaries retain the same candidate objects. */
export const attachPreviousScores = async (
  comparisons: readonly { input: RecommendationInput; result: DailyResult }[],
  routes: readonly Route[],
  ownerId: string,
  now: Date,
  source: unknown,
  history: unknown,
  remember: ScoreBaselineStore,
) => {
  const routesById = new Map(routes.map((route) => [route.id, route]));
  const routeHashes = new Map(
    await Promise.all(
      routes.map(
        async (route) =>
          [
            route.id,
            await fingerprint({
              sourceHash: route.sourceHash,
              surface: comparisons[0]?.input.preferences.preferDryRoads
                ? route.surface?.sections
                : undefined,
              distanceM: route.distanceM,
              ascentM: route.ascentM,
              legs: route.legs,
              weatherLocations: route.weatherLocations,
            }),
          ] as const,
      ),
    ),
  );
  const instant = Temporal.Instant.from(now.toISOString());
  const viewed = new Map<string, string>();
  const entries = await Promise.all(
    comparisons.flatMap(({ input, result }) =>
      result.rankings.flatMap((ranked) => {
        const best = ranked.best;
        if (!best || !routesById.has(ranked.routeId)) return [];
        let viewedOn = viewed.get(input.timeZone);
        if (!viewedOn) {
          viewedOn = instant
            .toZonedDateTimeISO(input.timeZone)
            .toPlainDate()
            .toString();
          viewed.set(input.timeZone, viewedOn);
        }
        return [
          (async () => ({
            candidate: best,
            key: await fingerprint({
              algorithm: ALGORITHM_VERSION,
              climateVersion: climateVersionsFor(
                input,
                best.temperatureAssessment.seasonal,
              ),
              route: routeHashes.get(ranked.routeId),
              routeId: ranked.routeId,
              viewedOn,
              date: input.date,
              timeZone: input.timeZone,
              preferences: input.preferences,
              adaptation: best.temperatureAssessment.adaptation?.status,
              roadScoringApplied: best.roadConditions?.scoringApplied,
              roadModel: best.roadConditions?.modelVersion,
              riding: input.riding,
              weather: input.weather,
              forecast: input.forecast,
              source,
              history,
              // A passing departure or changing coverage must not masquerade as a
              // weather-driven improvement. The best slot may move within this set.
              slots: [...ranked.assessedDepartures].sort((a, b) =>
                a.departureAt.localeCompare(b.departureAt),
              ),
            }),
            routeId: ranked.routeId,
            score: best.score,
            generatedAt: now.toISOString(),
          }))(),
        ];
      }),
    ),
  );
  if (!entries.length) return;
  try {
    const previous = await remember(ownerId, entries, now);
    for (const entry of entries) {
      const earlier = previous.get(entry.key);
      entry.candidate.previous =
        earlier && earlier.generatedAt < entry.generatedAt ? earlier : null;
    }
  } catch {
    // A missing trend must never discard an otherwise usable recommendation.
    console.warn('Score baseline storage unavailable.');
  }
};
