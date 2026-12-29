import { Temporal } from '@js-temporal/polyfill';
import { AppError } from '../errors.ts';
import { defaultSettings } from '../recommendations/input.ts';
import { loadPause } from '../worker/wasm.ts';

export { pauseInputSchema } from '../schemas/library-input.ts';
export type Pause = {
  until: string | null;
  resumesAt: string | null;
  pausedAt: string;
};
export const localToday = (at: Date, timeZone: string) =>
  Temporal.Instant.from(at.toISOString())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();

// Omitting plainTime selects the first instant of the local day, including
// zones where a clock change skips midnight. Never add fixed 24-hour periods.
export const pauseResumesAt = (until: string, timeZone: string) =>
  Temporal.PlainDate.from(until)
    .toZonedDateTime(timeZone)
    .toInstant()
    .toString({ fractionalSecondDigits: 3 });

export const validatePauseDate = (
  until: string | null,
  timeZone: string,
  at: Date,
) => {
  if (until === null) return;
  const today = localToday(at, timeZone);
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new RangeError();
    const date = Temporal.PlainDate.from(until);
    const days = today.until(date).days;
    if (days > 0 && days <= 365) return;
  } catch {
    // Invalid calendar dates share the range error, not a JSON/type error.
  }
  throw new AppError(
    422,
    'PAUSE_DATE_OUT_OF_RANGE',
    'Choose a real date after today and at most 365 days ahead in your profile time zone.',
  );
};

export const activePause = (pause: Pause | null, at: Date): Pause | null =>
  pause && (!pause.resumesAt || pause.resumesAt > at.toISOString())
    ? pause
    : null;

// Keep expired rows readable for monitoring: a plan created during a pause
// still needs a quiet first assessment even if no job ran before it expired.
// Resolve the current profile zone in the same read; no stale UTC copy to sync.
export const readPause = async (
  db: D1Database,
  owner: string,
  timeZone?: string,
): Promise<Pause | null> => {
  const row: {
    until_date: string | null;
    paused_at: string;
    time_zone: string | null;
  } | null = await loadPause(db, owner);
  return row
    ? {
        until: row.until_date,
        resumesAt: row.until_date
          ? pauseResumesAt(
              row.until_date,
              timeZone ?? row.time_zone ?? defaultSettings.timeZone,
            )
          : null,
        pausedAt: row.paused_at,
      }
    : null;
};
