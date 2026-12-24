import { getTimes } from 'suncalc';

// Use the station's mean available daylight in each month, including leap days.
// Calculate once at import time. Longitude only determines the local solar date.
export const daylightHours = (latitude: number) => {
  const hours = Array<number>(12).fill(0);
  const date = new Date(Date.UTC(1991, 0, 1, 12));
  while (date.getUTCFullYear() <= 2020) {
    const { sunrise, sunset, alwaysUp } = getTimes(date, latitude, 0, 0, 0);
    const duration = alwaysUp
      ? 24
      : sunrise && sunset
        ? (sunset.getTime() - sunrise.getTime()) / 3_600_000
        : 0;
    const month = date.getUTCMonth();
    hours[month] = (hours[month] ?? 0) + duration / 30;
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return hours;
};
