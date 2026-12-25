import { describe, expect, test } from 'bun:test';
import type { WindEffect } from '@ride-on/core/types';
import { profile, spot } from './profile.ts';
import { KM } from './units.ts';

const heights = [20, 60, 130, 40, 20];
const wind = (effects: WindEffect[], metres: number) =>
  effects.map((effect, i) => ({
    effect,
    fromM: (metres / effects.length) * i,
    toM: (metres / effects.length) * (i + 1),
  }));

describe('hills', () => {
  test('scale to the next 100 m, and never less than 100', () => {
    const grid = (tops: number[]) =>
      profile(tops, 40_000, [], KM)?.hills?.grid.map(({ label }) => label);
    expect(grid(heights)).toEqual(['0', '100', '200 m']);
    expect(grid([5, 12, 8])).toEqual(['0', '50', '100 m']);
  });

  test('mark the highest point, with its label inside the plot', () => {
    expect(profile(heights, 40_000, [], KM)?.hills?.peak).toEqual({
      x: 142,
      y: 56.9,
      labelX: 142,
      label: '130 m',
    });
    expect(profile([200, 10], 40_000, [], KM)?.hills?.peak).toMatchObject({
      x: 0,
      labelX: 14,
    });
  });

  test('leave the wind strip out without a forecast', () => {
    const chart = profile(heights, 40_000, [], KM);
    expect(chart?.viewBox).toBe('0 0 320 138');
    expect(chart?.label).toBe(
      'Elevation along the route, from 20 to 130 metres',
    );
  });
});

describe('the axis', () => {
  const labels = (metres: number) =>
    profile(heights, metres, [], KM)?.ticks.map(({ label }) => label);

  test('puts the unit on the last label only', () => {
    expect(labels(9_000)).toEqual(['0', '2', '4', '6', '8 km']);
    expect(labels(51_000)).toEqual(['0', '10', '20', '30', '40', '50 km']);
    expect(labels(160_000)).toEqual(['0', '50', '100', '150 km']);
  });
});

describe('the wind strip', () => {
  test('joins what feels the same, with a gap between', () => {
    const chart = profile(
      heights,
      40_000,
      wind(['tailwind', 'tailwind', 'crosswind', 'headwind'], 40_000),
      KM,
    );
    expect(chart?.wind).toEqual([
      { x: 0, width: 142, effect: 'tailwind' },
      { x: 143, width: 70, effect: 'crosswind' },
      { x: 214, width: 70, effect: 'headwind' },
    ]);
  });

  test('stands alone when the route has no elevation', () => {
    const chart = profile(null, 40_000, wind(['tailwind'], 40_000), KM);
    expect(chart?.hills).toBeNull();
    expect(chart?.viewBox).toBe('0 120 320 34');
    expect(chart?.label).toBe('Wind along the route');
  });

  test('is nothing at all with neither', () => {
    expect(profile(null, 40_000, [], KM)).toBeNull();
  });
});

describe('a point on the route', () => {
  test('reads distance, height and wind', () => {
    const stretches = wind(['tailwind', 'headwind'], 40_000);
    expect(spot(0.25, heights, 40_000, stretches, KM).read).toBe(
      '10 km · 60 m · Tailwind',
    );
    expect(spot(1, heights, 40_000, stretches, KM).read).toBe(
      '40 km · 20 m · Headwind',
    );
  });

  test('leaves out what it has no data for', () => {
    expect(spot(0.5, null, 12_000, [], KM)).toEqual({
      y: null,
      distance: '6.0 km',
      height: null,
      read: '6.0 km',
    });
  });
});
