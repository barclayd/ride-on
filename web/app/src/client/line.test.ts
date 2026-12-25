import { describe, expect, test } from 'bun:test';
import type { Line } from '../geometry.ts';
import { cut, measure, nearest, pointAt, windPieces } from './line.ts';

// On the equator a degree is the same length both ways, so fractions are easy to read.
const out: Line = [
  [0, 0],
  [0.1, 0],
  [0.1, 0.1],
];
const along = measure(out);

describe('a place on the route', () => {
  test('is a fraction of its length', () => {
    expect(along.map((d) => Number(d.toFixed(3)))).toEqual([0, 0.5, 1]);
    expect(measure([[1, 1]])).toEqual([0]);
  });

  test('sits between the points either side', () => {
    expect(pointAt(out, along, 0)).toEqual([0, 0]);
    expect(pointAt(out, along, 0.25)[0]).toBeCloseTo(0.05);
    expect(pointAt(out, along, 1)).toEqual([0.1, 0.1]);
  });

  test('cuts a stretch out, corners included', () => {
    const part = cut(out, along, 0.25, 0.75);
    expect(part).toHaveLength(3);
    expect(part[1]).toEqual([0.1, 0]);
    expect(part[2]?.[1]).toBeCloseTo(0.05);
  });

  test('is found from a point beside the line', () => {
    expect(nearest(out, along, [0.05, 0.004])).toBeCloseTo(0.25);
    expect(nearest(out, along, [0.2, 0.05])).toBeCloseTo(0.75);
    expect(nearest(out, along, [-1, -1])).toBe(0);
  });
});

describe('the wind on the map', () => {
  const wind = (effects: ('tailwind' | 'headwind')[], metres: number) =>
    effects.map((effect, i) => ({
      effect,
      fromM: (metres / effects.length) * i,
      toM: (metres / effects.length) * (i + 1),
    }));

  test('joins stretches that feel the same', () => {
    const pieces = windPieces(
      out,
      along,
      wind(['tailwind', 'tailwind', 'headwind', 'headwind'], 22_000),
    );
    expect(pieces.map((p) => [p.effect, p.back])).toEqual([
      ['tailwind', false],
      ['headwind', false],
    ]);
  });

  test('marks the way back over the same road', () => {
    const line: Line = [
      [0, 0],
      [0.1, 0],
      [0, 0],
    ];
    const pieces = windPieces(
      line,
      measure(line),
      wind(['tailwind', 'headwind'], 22_000),
    );
    // The turn itself is too soon to be the way back.
    expect(pieces.map((p) => [p.effect, p.back])).toEqual([
      ['tailwind', false],
      ['headwind', false],
      ['headwind', true],
    ]);
  });

  test('leaves a road that only crosses itself alone', () => {
    const line: Line = [
      [0, 0],
      [0.1, 0],
      [0.1, 0.05],
      [0.05, 0.05],
      [0.05, -0.05],
    ];
    expect(
      windPieces(line, measure(line), wind(['tailwind'], 38_000)).map(
        (p) => p.back,
      ),
    ).toEqual([false]);
  });

  test('draws nothing without a forecast', () => {
    expect(windPieces(out, along, [])).toEqual([]);
  });
});
