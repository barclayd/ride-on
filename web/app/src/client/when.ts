// When to Ride (SPEC §7.9): a ride's own week and window. Pure, so it runs in tests; detail.tsx
// turns it into markup.

import { clock } from '@ride-on/core/format';
import type { Plan } from './plans.ts';
import {
  clamp,
  EARLIEST,
  LATEST,
  minutes,
  time,
  type Window,
} from './prefs.ts';
import {
  type DaySummary,
  type DayTile,
  type PlanningWindow,
  type Ranking,
  strip,
} from './view.ts';

/** The part of the day a ride is for. Null follows the rider's usual window. */
export type RideWindow = PlanningWindow | null;
export type WindowMode = 'usual' | 'daylight' | 'own';
export type WhenInput = {
  /** The ride's own best score each day; empty until its answer is in. */
  week: DaySummary[];
  day: string;
  window: RideWindow;
  usual: PlanningWindow;
  today: string;
  /** The ride's plan, which has a dot on its day. */
  plan?: Plan | null;
};
export type When = {
  tiles: DayTile[];
  text: string;
  mode: WindowMode;
  modes: { value: WindowMode; label: string }[];
  /** The times on show, or the ones Own Times starts from. */
  own: Window;
};

export const sameWindow = (a: RideWindow, b: RideWindow) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a !== 'daylight' &&
    b !== 'daylight' &&
    a.start === b.start &&
    a.end === b.end);
/** The rider's usual window is null, whichever way they got to it. */
export const orUsual = (window: RideWindow, usual: PlanningWindow) =>
  sameWindow(window, usual) ? null : window;

const HALF = 30;
const inHalves = (start: number, end: number): Window => {
  const from = clamp(Math.ceil(start / HALF) * HALF, EARLIEST, LATEST - HALF);
  const to = clamp(Math.floor(end / HALF) * HALF, from + HALF, LATEST);
  return { start: time(from), end: time(to) };
};
/** One end to its next half hour, never past the other. */
export const stepWindow = (
  { start, end }: Window,
  side: keyof Window,
  by: -1 | 1,
): Window => {
  const at = minutes(side === 'start' ? start : end) / HALF;
  const next = (by > 0 ? Math.floor(at) + 1 : Math.ceil(at) - 1) * HALF;
  return side === 'start'
    ? {
        start: time(
          clamp(
            next,
            EARLIEST,
            Math.floor((minutes(end) - HALF) / HALF) * HALF,
          ),
        ),
        end,
      }
    : {
        start,
        end: time(
          clamp(next, Math.ceil((minutes(start) + HALF) / HALF) * HALF, LATEST),
        ),
      };
};

const DAYLIGHT = 'Any daylight';
const range = ({ start, end }: Window) => `${start}–${end}`;
const textOf = (window: RideWindow, usual: PlanningWindow) => {
  const asked = window ?? usual;
  if (asked === 'daylight') return DAYLIGHT;
  return window ? range(asked) : `Usual, ${range(asked)}`;
};

export const whenOf = (
  { week, day, window, usual, today, plan }: WhenInput,
  effective: Ranking['effectiveWindow'],
  timeZone: string,
): When => {
  const asked = window ?? usual;
  const own =
    asked !== 'daylight'
      ? asked
      : effective && {
          start: clock(effective.start, timeZone),
          end: clock(effective.end, timeZone),
        };
  const mode =
    asked === 'daylight' ? 'daylight' : window === null ? 'usual' : 'own';
  return {
    tiles: strip(week, day, today).tiles.map((tile) => ({
      ...tile,
      selected: tile.date === day,
      ...(tile.date === plan?.date && {
        label: `${tile.label}, planned`,
        dots: [plan.routeId],
      }),
    })),
    text: textOf(window, usual),
    mode,
    modes: [
      ...(usual === 'daylight'
        ? []
        : [{ value: 'usual' as const, label: 'Usual' }]),
      { value: 'daylight', label: DAYLIGHT },
      { value: 'own', label: 'Own times' },
    ],
    own:
      mode === 'own' && own
        ? own
        : inHalves(
            own ? minutes(own.start) : EARLIEST,
            own ? minutes(own.end) : LATEST,
          ),
  };
};
