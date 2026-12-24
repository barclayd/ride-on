import { expect, test } from 'bun:test';
import {
  addDays,
  clock,
  convert,
  dayMonth,
  degrees,
  monthLabel,
  regionUnits,
  speed,
  updatedText,
  validateRange,
} from '../src/format';

test('distance range validation and units', () => {
  expect(validateRange('10', '20', 'km')).toEqual({
    fromError: null,
    toError: null,
    km: [10, 20],
  });
  expect(validateRange('', '5', 'km').fromError).toBe('Enter a distance.');
  expect(validateRange('-1', '5', 'km').fromError).toBe("Can't be below 0.");
  expect(validateRange('1a', '5', 'km').fromError).toBe(
    'Use numbers only, for example 15 or 22.5.',
  );
  expect(validateRange('0', '0', 'km').toError).toBe('Must be more than 0.');
  expect(validateRange('10', '500', 'km').toError).toBe('Can be up to 400 km.');
  expect(validateRange('30', '20', 'km').fromError).toBe(
    "Can't be more than To.",
  );
  expect(validateRange('10', '20', 'mi').km?.map(Math.round)).toEqual([16, 32]);
  expect(convert('20', 'km', 'mi')).toBe('12.4');
  expect(convert('12.4', 'mi', 'km')).toBe('20');
  expect(convert('abc', 'km', 'mi')).toBe('abc');
});

test('dates read without a year in the same year', () => {
  const today = '2026-10-14';
  expect(dayMonth('2026-09-22', today)).toBe('22 Sep');
  expect(dayMonth('2025-12-30', today)).toBe('30 Dec 2025');
  expect(monthLabel('2026-10-11', today)).toBe('October');
  expect(monthLabel('2025-12-30', today)).toBe('December 2025');
});

test('units: region defaults and display conversion', () => {
  expect(regionUnits('en-US')).toEqual({ temperature: '°F', wind: 'mph' });
  expect(regionUnits('en-GB')).toEqual({ temperature: '°C', wind: 'mph' });
  expect(regionUnits('de-DE')).toEqual({ temperature: '°C', wind: 'km/h' });
  expect(regionUnits('fr')).toEqual({ temperature: '°C', wind: 'km/h' });
  const us = regionUnits('en-US');
  expect(degrees(10, us)).toBe(50);
  expect(degrees(-5, us)).toBe(23);
  expect(speed(15, us)).toBe('9 mph');
  expect(speed(15, regionUnits('de'))).toBe('15 km/h');
});

test('how old the forecast is', () => {
  const at = '2026-10-11T10:00:00Z';
  expect(updatedText(at, new Date('2026-10-11T10:00:40Z'))).toBe(
    'Updated just now',
  );
  expect(updatedText(at, new Date('2026-10-11T10:05:00Z'))).toBe(
    'Updated 5 minutes ago',
  );
  expect(updatedText(at, new Date('2026-10-11T12:30:00Z'))).toBe(
    'Updated 2 hours ago',
  );
});

test('clock times and dates hold across the clock change', () => {
  expect(clock('2026-10-24T08:30:00Z', 'Europe/London')).toBe('09:30');
  expect(clock('2026-10-25T08:30:00Z', 'Europe/London')).toBe('08:30');
  expect(addDays('2026-10-24', 2)).toBe('2026-10-26');
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
});
