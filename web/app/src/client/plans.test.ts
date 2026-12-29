import { expect, test } from 'bun:test';
import { isPlanned, planRow, together } from './plans.ts';

const USUAL = { start: '09:00', end: '14:00' };
const on = { day: '2026-10-25', window: null, usual: USUAL };
const plan = { routeId: 'kl', date: '2026-10-25', window: null };

test('a ride is planned on its day, in its window, however the usual one was chosen', () => {
  expect(isPlanned(plan, on)).toBe(true);
  expect(isPlanned(plan, { ...on, window: USUAL })).toBe(true);
  expect(isPlanned(plan, { ...on, window: 'daylight' })).toBe(false);
  expect(isPlanned(plan, { ...on, day: '2026-10-26' })).toBe(false);
  expect(isPlanned(null, on)).toBe(false);
});

test('the button plans, moves or updates, and goes when there’s nothing to change', () => {
  const text = 'Planned for Sun 25 Oct';
  expect(planRow(null, on, true)).toEqual({
    text: null,
    action: 'Plan for Sun 25 Oct',
  });
  expect(planRow(plan, on, true)).toEqual({ text, action: null });
  expect(planRow(plan, { ...on, day: '2026-10-26' }, true)).toEqual({
    text,
    action: 'Move Plan to Mon 26 Oct',
  });
  expect(planRow(plan, { ...on, window: 'daylight' }, true)).toEqual({
    text,
    action: 'Update Plan',
  });
});

test('only a ride with a score can be planned', () => {
  expect(planRow(null, on, false)).toBeNull();
  expect(planRow(plan, { ...on, day: '2026-10-26' }, false)?.action).toBeNull();
});

test('rides on the same day in the same window share a request', () => {
  const ask = (
    id: string,
    day: string,
    window: typeof USUAL | null = null,
  ) => ({
    id,
    day,
    window,
  });
  const groups = together([
    ask('a', '2026-10-25'),
    ask('b', '2026-10-26'),
    ask('c', '2026-10-25'),
    ask('d', '2026-10-25', USUAL),
  ]);
  expect(groups.map((group) => group.map(({ id }) => id))).toEqual([
    ['a', 'c'],
    ['b'],
    ['d'],
  ]);
});
