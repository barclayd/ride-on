import { expect, test } from 'bun:test';
import type { DaySummary } from './view.ts';
import {
  orUsual,
  sameWindow,
  stepWindow,
  type WhenInput,
  whenOf,
} from './when.ts';

const day = (date: string, quality: number): DaySummary => ({
  date,
  availability: 'full',
  availabilityReason: 'available',
  quality,
  best: { standards: { status: 'meets', failures: [] } },
  selected: false,
});
const USUAL = { start: '09:00', end: '14:00' };
const when = (
  extra: Partial<WhenInput> = {},
  effective?: { start: string; end: string },
) =>
  whenOf(
    {
      week: [day('2026-12-29', 71), day('2026-12-30', 88)],
      day: '2026-12-30',
      window: null,
      usual: USUAL,
      today: '2026-12-29',
      ...extra,
    },
    effective,
    'Europe/London',
  );

test('the week is the ride’s own, and its day stays on while the scores are on their way', () => {
  expect(when().tiles.map(({ text }) => text)).toEqual([
    '71',
    '88',
    '',
    '',
    '',
    '',
    '',
  ]);
  const waiting = when({ week: [] }).tiles;
  expect(waiting).toHaveLength(7);
  expect(waiting.filter((tile) => tile.selected).map((t) => t.date)).toEqual([
    '2026-12-30',
  ]);
});

test('the day it’s planned for has its dot, and says so', () => {
  const plan = { routeId: 'kl', date: '2026-12-29', window: null };
  const [first, second] = when({ plan }).tiles;
  expect(first?.dots).toEqual(['kl']);
  expect(first?.label).toEndWith(', planned');
  expect(second?.dots).toBeUndefined();
});

test('the window reads as the usual one, any daylight or its own times', () => {
  expect(when()).toMatchObject({ mode: 'usual', text: 'Usual, 09:00–14:00' });
  expect(when({ window: 'daylight' })).toMatchObject({
    mode: 'daylight',
    text: 'Any daylight',
  });
  expect(when({ window: { start: '10:00', end: '15:00' } })).toMatchObject({
    mode: 'own',
    text: '10:00–15:00',
  });
});

test('a usual window of daylight isn’t offered twice', () => {
  const all = when({ usual: 'daylight' });
  expect(all).toMatchObject({ mode: 'daylight', text: 'Any daylight' });
  expect(all.modes.map(({ value }) => value)).toEqual(['daylight', 'own']);
  expect(when().modes.map(({ value }) => value)).toEqual([
    'usual',
    'daylight',
    'own',
  ]);
});

test('own times start from the window on show, in half hours', () => {
  expect(when().own).toEqual(USUAL);
  expect(when({ usual: { start: '09:15', end: '13:45' } }).own).toEqual({
    start: '09:30',
    end: '13:30',
  });
  expect(
    when(
      { window: 'daylight' },
      { start: '2026-12-30T08:06:00Z', end: '2026-12-30T15:58:00Z' },
    ).own,
  ).toEqual({ start: '08:30', end: '15:30' });
  expect(when({ window: 'daylight' }).own).toEqual({
    start: '05:00',
    end: '21:00',
  });
  expect(when({ window: { start: '09:15', end: '13:45' } }).own).toEqual({
    start: '09:15',
    end: '13:45',
  });
});

test('own times move by half an hour, inside the day, and never cross', () => {
  expect(stepWindow(USUAL, 'start', 1)).toEqual({
    start: '09:30',
    end: '14:00',
  });
  expect(stepWindow(USUAL, 'end', -1)).toEqual({
    start: '09:00',
    end: '13:30',
  });
  const quarter = { start: '09:15', end: '13:45' };
  expect(stepWindow(quarter, 'start', 1).start).toBe('09:30');
  expect(stepWindow(quarter, 'start', -1).start).toBe('09:00');
  expect(stepWindow(quarter, 'end', 1).end).toBe('14:00');
  const tight = { start: '10:00', end: '10:30' };
  expect(stepWindow(tight, 'start', 1)).toEqual(tight);
  expect(stepWindow(tight, 'end', -1)).toEqual(tight);
  const all = { start: '05:00', end: '21:00' };
  expect(stepWindow(all, 'start', -1)).toEqual(all);
  expect(stepWindow(all, 'end', 1)).toEqual(all);
});

test('the usual window is the usual one, whichever way it was chosen', () => {
  expect(orUsual({ ...USUAL }, USUAL)).toBeNull();
  expect(orUsual('daylight', 'daylight')).toBeNull();
  expect(orUsual('daylight', USUAL)).toBe('daylight');
  expect(sameWindow(null, 'daylight')).toBe(false);
  expect(sameWindow({ ...USUAL }, { ...USUAL })).toBe(true);
});
