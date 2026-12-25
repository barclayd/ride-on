// The arithmetic a route's line shares between the map and its profile. A place on the route is a
// fraction of its length, 0–1, so the two never have to agree on metres. Pure, so it runs in tests.

import type { WindEffect } from '@ride-on/core/types';
import type { Line } from '../geometry.ts';

type Point = Line[number];
type Stretch = { fromM: number; toM: number; effect: WindEffect };
/** `back` is road already ridden the other way, which the map draws beside the first pass. */
export type WindPiece = { effect: WindEffect; back: boolean; line: Line };

const RAD = Math.PI / 180;
const METRES = 111_320; // a degree of latitude

/** How far along each point is. */
export const measure = (line: Line): number[] => {
  let total = 0;
  const along = line.map(([x, y], i) => {
    const last = line[i - 1];
    if (last)
      total += Math.hypot((x - last[0]) * Math.cos(last[1] * RAD), y - last[1]);
    return total;
  });
  return total ? along.map((d) => d / total) : along;
};

export const pointAt = (line: Line, along: number[], t: number): Point => {
  const i = Math.max(
    1,
    along.findIndex((d) => d >= t),
  );
  const [a, b] = [line[i - 1], line[i]];
  if (!a || !b) return line[0] ?? [0, 0];
  const [from, to] = [along[i - 1] ?? 0, along[i] ?? 0];
  const part =
    to > from ? Math.min(1, Math.max(0, (t - from) / (to - from))) : 0;
  return [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part];
};

export const cut = (
  line: Line,
  along: number[],
  from: number,
  to: number,
): Line => [
  pointAt(line, along, from),
  ...line.filter((_, i) => {
    const d = along[i] ?? 0;
    return d > from && d < to;
  }),
  pointAt(line, along, to),
];

/** The fraction along the route of the place on it closest to a point. */
export const nearest = (line: Line, along: number[], [px, py]: Point) => {
  const squash = Math.cos(py * RAD);
  let best = { t: 0, d: Number.POSITIVE_INFINITY };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    if (!a || !b) continue;
    const [dx, dy] = [(b[0] - a[0]) * squash, b[1] - a[1]];
    const [qx, qy] = [(px - a[0]) * squash, py - a[1]];
    const length = dx * dx + dy * dy;
    const part = length
      ? Math.min(1, Math.max(0, (qx * dx + qy * dy) / length))
      : 0;
    const d = Math.hypot(qx - dx * part, qy - dy * part);
    if (d < best.d) {
      const [from, to] = [along[i - 1] ?? 0, along[i] ?? 0];
      best = { t: from + (to - from) * part, d };
    }
  }
  return best.t;
};

const CELL = 25; // metres: the two sides of a road, and two drawings of it, land in touching cells
const LATER = 0.1; // of the ride: nearer than this is a bend, not the way back
const SHORTEST = 300; // metres: a crossroads or a gap in the match

/** The parts of the route that go back over road it has already covered (iOS `besideRetraced`). */
const retraced = (line: Line, along: number[], metres: number) => {
  const steps = Math.ceil(metres / CELL) * 2;
  const first = new Map<string, number>();
  const runs: { from: number; to: number }[] = [];
  const squash = Math.cos((line[0]?.[1] ?? 0) * RAD);
  let i = 1;
  for (let step = 0; step <= steps; step++) {
    const t = step / steps;
    while (i < line.length - 1 && (along[i] ?? 1) < t) i++;
    const [x, y] = pointAt(
      line.slice(i - 1, i + 1),
      along.slice(i - 1, i + 1),
      t,
    );
    const cx = Math.floor((x * squash * METRES) / CELL);
    const cy = Math.floor((y * METRES) / CELL);
    const seen = [-1, 0, 1].some((dx) =>
      [-1, 0, 1].some(
        (dy) => (first.get(`${cx + dx},${cy + dy}`) ?? 1) <= t - LATER,
      ),
    );
    if (!first.has(`${cx},${cy}`)) first.set(`${cx},${cy}`, t);
    const last = runs.at(-1);
    if (!seen) continue;
    if (last && (t - last.to) * metres < SHORTEST) last.to = t;
    else runs.push({ from: t, to: t });
  }
  return runs.filter((run) => (run.to - run.from) * metres >= SHORTEST);
};

/** The wind along the line, joined where it doesn't change and split where the route turns back. */
export const windPieces = (
  line: Line,
  along: number[],
  stretches: Stretch[],
): WindPiece[] => {
  const metres = stretches.at(-1)?.toM ?? 0;
  if (!metres || line.length < 2) return [];
  const back = retraced(line, along, metres);
  const joined: { from: number; to: number; effect: WindEffect }[] = [];
  for (const s of stretches) {
    const last = joined.at(-1);
    if (last?.effect === s.effect) last.to = s.toM / metres;
    else
      joined.push({
        from: s.fromM / metres,
        to: s.toM / metres,
        effect: s.effect,
      });
  }
  return joined.flatMap(({ from, to, effect }) => {
    const edges = [
      from,
      ...back
        .flatMap((run) => [run.from, run.to])
        .filter((t) => t > from && t < to),
      to,
    ];
    return edges.slice(1).flatMap((end, i) => {
      const start = edges[i] ?? from;
      if (end <= start) return [];
      const middle = (start + end) / 2;
      return {
        effect,
        back: back.some((run) => run.from <= middle && middle <= run.to),
        line: cut(line, along, start, end),
      };
    });
  });
};
