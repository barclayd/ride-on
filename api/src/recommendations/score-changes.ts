import { z } from 'zod';
import type { Route } from '../routes/model.ts';
import { selectionSchema } from '../routes/selection.ts';
import { nextScore, saveChanges } from '../worker/wasm.ts';
import { ALGORITHM_VERSION, climateVersionsFor } from './engine.ts';
import { fingerprint } from './fingerprint.ts';
import type { RecommendationInput } from './input.ts';
import { datesBetween, type planningDaysSchema } from './planning.ts';
import type { DailyResult } from './presentation.ts';

const scoreChangeSchema = z.object({
  by: z
    .number()
    .int()
    .refine((by) => Math.abs(by) >= 1),
  from: z.number().int().min(0).max(100),
  to: z.number().int().min(0).max(100),
  changedAt: z.iso.datetime(),
});
export type ScoreChange = z.infer<typeof scoreChangeSchema>;
export type ScoreChangeEntry = {
  routeId: string;
  planKey: string;
  contextKey: string;
  score: number;
};
type State = {
  route_id: string;
  context_key: string;
  reference_score: number;
  change_json: string | null;
  revision: string;
  evaluated_at: number;
};
export type ScoreChangeStore = (
  ownerId: string,
  entries: readonly ScoreChangeEntry[],
  now: Date,
) => Promise<ReadonlyMap<string, ScoreChange | null>>;

export const SCORE_CHANGE_RETENTION_MS = 30 * 86_400_000;
export const SCORE_CHANGE_OWNER_LIMIT = 1000;
const storedChange = (row: State) =>
  row.change_json ? scoreChangeSchema.parse(JSON.parse(row.change_json)) : null;

/** The badge and reference are separate: quiet rebases keep the historical
 * change, while sub-threshold noise does not move the reference. */
export const nextScoreChange = (
  previous: {
    contextKey: string;
    reference: number;
    change: ScoreChange | null;
  } | null,
  entry: ScoreChangeEntry,
  now: Date,
) => {
  return nextScore(previous, entry, now) as {
    reference: number;
    change: ScoreChange | null;
  };
};

export const createScoreChangeStore =
  (db: D1Database): ScoreChangeStore =>
  (owner, entries, now) =>
    saveChanges(
      {
        db,
        retention: SCORE_CHANGE_RETENTION_MS,
        limit: SCORE_CHANGE_OWNER_LIMIT,
        storedChange,
        readSelection: (json: string) =>
          selectionSchema.parse(JSON.parse(json)),
        uuid: () => crypto.randomUUID(),
      },
      owner,
      [...entries],
      now,
    ) as Promise<Map<string, ScoreChange | null>>;

/** Presets retain their names; all explicit selections compare their original
 * dates, before clipping past dates or the provider horizon. */
export const scoreChangePlanKey = (
  days: z.infer<typeof planningDaysSchema>,
  window: RecommendationInput['riding']['window'],
) =>
  fingerprint({
    days:
      days.kind === 'preset'
        ? days
        : {
            kind: 'dates',
            dates:
              days.kind === 'range'
                ? datesBetween(days.start, days.end)
                : days.dates,
          },
    window,
  });

export const rememberScoreChanges = async (
  evaluation: Pick<DailyResult, 'rankings' | 'unranked'>,
  routes: readonly Route[],
  days: z.infer<typeof planningDaysSchema>,
  input: RecommendationInput,
  source: unknown,
  history: unknown,
  ownerId: string,
  now: Date,
  remember: ScoreChangeStore,
  fixed?: { routeId: string; trackedRideId: string; departureAt: string },
): Promise<ReadonlyMap<string, ScoreChange | null>> => {
  try {
    const planKey = await scoreChangePlanKey(days, input.riding.window);
    const routesById = new Map(routes.map((route) => [route.id, route]));
    const entries = await Promise.all(
      [...evaluation.rankings, ...evaluation.unranked].flatMap((ranked) => {
        const route = routesById.get(ranked.routeId);
        const best = ranked.best;
        if (!best || !route) return [];
        const adaptation = best.temperatureAssessment.adaptation?.status;
        const mode = !input.preferences.preferDryRoads
          ? 'off'
          : best.roadConditions?.scoringApplied
            ? 'adjusted'
            : 'fallback';
        const seasonal = best.temperatureAssessment.seasonal;
        const basis = adaptation
          ? `${mode}-${adaptation}-${seasonal.source?.version ?? 'none'}-${seasonal.coveredDistanceFraction}`
          : mode;
        return [
          (async () => ({
            routeId: route.id,
            planKey,
            score: Math.round(best.score),
            contextKey: `${basis}:${await fingerprint({
              algorithm: ALGORITHM_VERSION,
              climateVersion: climateVersionsFor(
                input,
                best.temperatureAssessment.seasonal,
              ),
              route: {
                sourceHash: route.sourceHash,
                surface: input.preferences.preferDryRoads
                  ? route.surface?.sections
                  : undefined,
                distanceM: route.distanceM,
                ascentM: route.ascentM,
                legs: route.legs,
                weatherLocations: route.weatherLocations,
              },
              timeZone: input.timeZone,
              preferences: input.preferences,
              roadModel: best.roadConditions?.modelVersion,
              riding: input.riding,
              weather: input.weather,
              forecast: input.forecast,
              source,
              history,
              fixedDeparture:
                fixed?.routeId === ranked.routeId ? fixed : undefined,
              slots: [...ranked.assessedDepartures].sort((a, b) =>
                a.departureAt.localeCompare(b.departureAt),
              ),
            })}`,
          }))(),
        ];
      }),
    );
    return await remember(ownerId, entries, now);
  } catch {
    console.warn('Score change storage unavailable.');
    return new Map();
  }
};
