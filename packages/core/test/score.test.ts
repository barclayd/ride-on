import { expect, test } from 'bun:test';
import { isGold, notRecommended, scoreWord } from '../src/score';

test('scores read as the rider sees them: rounded', () => {
  expect(
    [100, 75, 74.5, 74.4, 60, 59.5, 59.4, 50, 49.5, 49.4].map(scoreWord),
  ).toEqual([
    'Great',
    'Great',
    'Great',
    'Good',
    'Good',
    'Good',
    'Fair',
    'Fair',
    'Fair',
    'Not recommended',
  ]);
  expect([90, 89.5, 89.4, null].map(isGold)).toEqual([
    true,
    true,
    false,
    false,
  ]);
  expect([49.4, 49.5, 0, null].map(notRecommended)).toEqual([
    true,
    false,
    true,
    false,
  ]);
});
