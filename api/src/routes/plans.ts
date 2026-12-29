import { AppError } from '../errors.ts';
import { datesBetween, localDate } from '../recommendations/planning.ts';
import { type RoutePlan, routePlanSchema } from '../schemas/route-plans.ts';

export const listRoutePlans = async (
  db: D1Database,
  owner: string,
  today: string,
) => {
  const rows = await db
    .prepare(`SELECT route_id, date, window_json, updated_at FROM route_plans
    WHERE owner_id = ? AND date >= ? ORDER BY date, route_id`)
    .bind(owner, today)
    .all<{
      route_id: string;
      date: string;
      window_json: string | null;
      updated_at: string;
    }>();
  return rows.results.map((row) =>
    routePlanSchema.parse({
      routeId: row.route_id,
      date: row.date,
      window: row.window_json === null ? null : JSON.parse(row.window_json),
      updatedAt: row.updated_at,
    }),
  );
};

export const putRoutePlan = async (
  db: D1Database,
  owner: string,
  plan: Omit<RoutePlan, 'updatedAt'>,
  now: Date,
  timeZone: string,
) => {
  const route = await db
    .prepare('SELECT 1 FROM routes WHERE owner_id = ? AND id = ?')
    .bind(owner, plan.routeId)
    .first();
  if (!route)
    throw new AppError(404, 'ROUTE_NOT_FOUND', 'The route was not found.');

  const today = localDate(now, timeZone);
  if (
    !datesBetween(today.toString(), today.add({ days: 6 }).toString()).includes(
      plan.date,
    )
  )
    throw new AppError(
      422,
      'PLAN_DATE_OUT_OF_RANGE',
      'Choose today or one of the next six days in your profile time zone.',
    );

  // Check membership inside the upsert so a concurrent removal cannot leave a plan behind.
  const updatedAt = now.toISOString();
  const saved = await db
    .prepare(`INSERT INTO route_plans (owner_id, route_id, date, window_json, updated_at)
    SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (
      SELECT 1 FROM route_selections s, json_each(s.selection_json, '$.routeIds') r
      WHERE s.owner_id = ?1 AND r.value = ?2)
    ON CONFLICT(owner_id, route_id) DO UPDATE SET
      date = excluded.date, window_json = excluded.window_json, updated_at = excluded.updated_at
    RETURNING route_id`)
    .bind(
      owner,
      plan.routeId,
      plan.date,
      plan.window === null ? null : JSON.stringify(plan.window),
      updatedAt,
    )
    .first();
  if (!saved)
    throw new AppError(
      422,
      'ROUTE_NOT_SHORTLISTED',
      'Add the route to your shortlist before planning it.',
    );
  return { ...plan, updatedAt };
};

export const deleteRoutePlan = async (
  db: D1Database,
  owner: string,
  routeId: string,
) => {
  await db
    .prepare('DELETE FROM route_plans WHERE owner_id = ? AND route_id = ?')
    .bind(owner, routeId)
    .run();
};
