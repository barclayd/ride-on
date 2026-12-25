import { expect, test } from 'bun:test';
import { googleUrl, ics } from './calendar.ts';

const ride = {
  routeId: 'r1',
  name: 'Kent lanes; hops, orchards & back',
  departureAt: '2026-10-24T08:00:00.000Z',
  finishAt: '2026-10-24T11:34:58.634Z',
  notes: 'Score 82, Great\n42.1 km · 420 m climb',
  url: 'https://app.example/routes/r1?day=2026-10-24',
};
const file = ics(ride, new Date('2026-10-23T07:00:00Z'));

test('Google gets the ride in its link', () => {
  const url = new URL(googleUrl(ride));
  expect(url.searchParams.get('text')).toBe(ride.name);
  expect(url.searchParams.get('dates')).toBe(
    '20261024T080000Z/20261024T113458Z',
  );
  expect(url.searchParams.get('details')).toContain(ride.url);
});

test('the file carries the same ride, escaped', () => {
  expect(file).toContain('DTSTART:20261024T080000Z\r\n');
  expect(file).toContain('SUMMARY:Kent lanes\\; hops\\, orchards & back\r\n');
  expect(file.replaceAll('\r\n ', '')).toContain(
    'DESCRIPTION:Score 82\\, Great\\n42.1 km · 420 m climb\\n\\nhttps://app.example/routes/r1?day=2026-10-24',
  );
});

test('no line of it is over 75 octets', () => {
  for (const line of file.split('\r\n'))
    expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
});
