import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { rideDate } from '../rides/store.ts';
import { recommendationRequestSchema, settingsPatchSchema } from './input.ts';
import { datesBetween, localDate, ridingWindowSchema } from './planning.ts';

export const nextWindowsSchema = settingsPatchSchema.safeExtend({
  routeIds: recommendationRequestSchema.shape.routeIds,
  after: z.strictObject({ date: rideDate, window: ridingWindowSchema }),
});
type NextWindowsRequest = z.infer<typeof nextWindowsSchema>;
/** Calendar policy is separate from evaluation and presentation; future presets
 * can reuse the same comparison service without additional forecast fan-out. */
export const nextWindowSearches = (
  after: NextWindowsRequest['after'],
  timeZone: string,
  now: Date,
) => {
  const today = localDate(now, timeZone);
  if (Temporal.PlainDate.compare(after.date, today) > 0)
    throw new AppError(
      400,
      'FUTURE_WINDOW',
      'The previous window date must be today or earlier.',
    );
  const tomorrow = today.add({ days: 1 }).toString();
  const earliest = today.add({ days: 2 });
  const weekday = Temporal.PlainDate.from(after.date).dayOfWeek;
  const sameWeekday = earliest
    .add({ days: (weekday - earliest.dayOfWeek + 7) % 7 })
    .toString();
  return [
    { kind: 'tomorrow' as const, dates: [tomorrow], window: after.window },
    {
      kind: 'same_weekday' as const,
      dates: [sameWeekday],
      window: after.window,
    },
    {
      kind: 'best_next_days' as const,
      dates: datesBetween(tomorrow, today.add({ days: 6 }).toString()),
      window: 'daylight' as const,
    },
  ];
};
