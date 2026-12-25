// "Along the Route": the hills and the wind on one axis, copied from iOS `RouteProfile` as drawn on
// boards 2b–2h, 6i and 6j. Positions are in the chart's own 320-wide box. Pure, so it runs in tests.

import type { WindEffect } from '@ride-on/core/types';

export const WIDTH = 284; // the plot; the height labels sit in the 36 beside it
export const BOX = 320;
const [TOP, BASE] = [24, 118];
const STEPS = [2, 5, 10, 20, 50, 100];

type Stretch = { fromM: number; toM: number; effect: WindEffect };
export const EFFECTS: Record<WindEffect, string> = {
  tailwind: 'Tailwind',
  crosswind: 'Crosswind',
  headwind: 'Headwind',
  light: 'Light wind',
};

export type Hills = {
  area: string;
  line: string;
  peak: { x: number; y: number; labelX: number; label: string };
  grid: { y: number; label: string }[];
};
export type Profile = {
  viewBox: string;
  label: string;
  hills: Hills | null;
  wind: { x: number; width: number; effect: WindEffect }[];
  ticks: { x: number; label: string }[];
  tickY: number;
};

const round = (n: number) => Math.round(n * 10) / 10;

const scaleTop = (heights: number[]) =>
  Math.max(100, Math.ceil(Math.max(...heights) / 100) * 100);

const y = (height: number, top: number) =>
  round(BASE - (Math.max(0, height) / top) * (BASE - TOP));

const hillsOf = (heights: number[]): Hills => {
  const top = scaleTop(heights);
  const x = (i: number) => round((i / (heights.length - 1)) * WIDTH);
  const line = heights.map((h, i) => `${x(i)} ${y(h, top)}`).join(' L');
  const highest = Math.max(...heights);
  const peak = heights.indexOf(highest);
  return {
    line: `M${line}`,
    area: `M0 ${BASE} L${line} L${WIDTH} ${BASE} Z`,
    peak: {
      x: x(peak),
      y: y(highest, top),
      labelX: Math.min(WIDTH - 14, Math.max(14, x(peak))),
      label: `${Math.round(highest)} m`,
    },
    grid: [0, top / 2, top].map((h) => ({
      y: y(h, top),
      label: h === top ? `${h} m` : String(h),
    })),
  };
};

const windOf = (stretches: Stretch[], metres: number) => {
  const joined: { from: number; to: number; effect: WindEffect }[] = [];
  for (const { fromM, toM, effect } of stretches) {
    const last = joined.at(-1);
    if (last?.effect === effect) last.to = toM;
    else joined.push({ from: fromM, to: toM, effect });
  }
  return joined.map(({ from, to, effect }, i) => {
    const gap = i ? 1 : 0;
    return {
      x: round((from / metres) * WIDTH + gap),
      width: Math.max(0.5, round(((to - from) / metres) * WIDTH - gap)),
      effect,
    };
  });
};

const ticksOf = (metres: number) => {
  const km = metres / 1000;
  const step = STEPS.find((s) => km / s <= 6) ?? 200;
  const count = Math.floor(km / step);
  return Array.from({ length: count + 1 }, (_, i) => ({
    x: round(((i * step) / km) * WIDTH),
    label: i === count ? `${i * step} km` : String(i * step),
  }));
};

/** Null when there's neither a hill nor a forecast to draw. */
export const profile = (
  heights: number[] | null,
  metres: number,
  stretches: Stretch[],
): Profile | null => {
  const hills = heights && heights.length > 1 ? hillsOf(heights) : null;
  const wind = windOf(stretches, stretches.at(-1)?.toM ?? metres);
  if (!hills && !wind.length) return null;
  return {
    viewBox: !hills
      ? `0 ${BASE + 2} ${BOX} 34`
      : `0 0 ${BOX} ${wind.length ? 154 : 138}`,
    label:
      hills && heights
        ? `Elevation along the route, from ${Math.round(Math.min(...heights))} to ${Math.round(Math.max(...heights))} metres`
        : 'Wind along the route',
    hills,
    wind,
    ticks: ticksOf(metres),
    tickY: wind.length ? 150 : 134,
  };
};

export type Spot = {
  /** Null without hills to stand on. */
  y: number | null;
  distance: string;
  height: string | null;
  /** The line above the chart: 31 km · 39 m · Tailwind. */
  read: string;
};

/** What's at a fraction of the way along. */
export const spot = (
  t: number,
  heights: number[] | null,
  metres: number,
  stretches: Stretch[],
): Spot => {
  const height = heights?.[Math.round(t * (heights.length - 1))];
  const length = stretches.at(-1)?.toM ?? 0;
  const effect = stretches.find(({ toM }) => t * length <= toM)?.effect;
  const km = (t * metres) / 1000;
  const distance = `${metres < 20_000 ? km.toFixed(1) : Math.round(km)} km`;
  return {
    y: height === undefined || !heights ? null : y(height, scaleTop(heights)),
    distance,
    height: height === undefined ? null : `${Math.round(height)} m`,
    read: [
      distance,
      height === undefined ? null : `${Math.round(height)} m`,
      effect ? EFFECTS[effect] : null,
    ]
      .filter(Boolean)
      .join(' · '),
  };
};
