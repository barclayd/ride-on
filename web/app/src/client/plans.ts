// Planned rides (SPEC §7.9). Pure, so it runs in tests: board.ts asks for their answers and saves them,
// and view.ts puts them on the page.

import { shortDate } from '@ride-on/core/format';
import type { RoutePlan } from '@ride-on/core/types';
import {
  type PlanningWindow,
  plannedFor,
  type Recommendations,
} from './view.ts';
import { orUsual, type RideWindow, sameWindow } from './when.ts';

/** The API keeps one for each shortlisted ride: a day, and a window that's null for the usual one. */
export type Plan = Pick<RoutePlan, 'routeId' | 'date' | 'window'>;
/** A plan with the newest answer for its own day and window. */
export type Planned = Plan & {
  recs: Recommendations | null;
  /** That answer couldn't be fetched, and nothing's on its way. */
  missed: boolean;
};
/** What a ride's page says about its plan: the plan there is, and what the button would do. */
export type PlanRow = { text: string | null; action: string | null };

/** The ride's own day and window are the ones it's planned for. */
export const isPlanned = (
  plan: Plan | null,
  {
    day,
    window,
    usual,
  }: { day: string; window: RideWindow; usual: PlanningWindow },
) =>
  plan?.date === day &&
  sameWindow(orUsual(plan.window, usual), orUsual(window, usual));

export const planRow = (
  plan: Plan | null,
  on: { day: string; window: RideWindow; usual: PlanningWindow },
  scored: boolean,
): PlanRow | null => {
  const to = shortDate(on.day);
  const change = !plan
    ? `Plan for ${to}`
    : plan.date === on.day
      ? 'Update Plan'
      : `Move Plan to ${to}`;
  const action = scored && !isPlanned(plan, on) ? change : null;
  return plan || action
    ? { text: plan && plannedFor(plan.date), action }
    : null;
};

/** Rides on the same day, in the same window, share a request. */
export const together = <T extends { day: string; window: RideWindow }>(
  asks: T[],
): T[][] => {
  const groups = new Map<string, T[]>();
  for (const ask of asks) {
    const key = JSON.stringify([ask.day, ask.window]);
    groups.set(key, [...(groups.get(key) ?? []), ask]);
  }
  return [...groups.values()];
};
