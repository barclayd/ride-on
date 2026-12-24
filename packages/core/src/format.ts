// Dates, times, units and distances as Ride On writes them (en-GB). Shared by the extension and the web app.
export const noon = (date: string) => new Date(`${date}T12:00:00Z`);
const utcFormat = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
const weekdayFormat = utcFormat({ weekday: 'short' });
const longWeekdayFormat = utcFormat({ weekday: 'long' });
const monthFormat = utcFormat({ month: 'short' });
const longMonthFormat = utcFormat({ month: 'long' });

export const weekday = (date: string) => weekdayFormat.format(noon(date));
export const dayOfMonth = (date: string) => Number(date.slice(8, 10));
// en-GB says "Sept"; the design says "Sep".
const month = (date: string) => monthFormat.format(noon(date)).slice(0, 3);
export const longWeekday = (date: string) =>
  longWeekdayFormat.format(noon(date));
export const shortDate = (date: string) =>
  `${weekday(date)} ${dayOfMonth(date)} ${month(date)}`;
export const addDays = (date: string, days: number) =>
  new Date(noon(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
export const localDate = (at: Date | string, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(at));
export const clock = (at: Date | string, timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(at));
export const hours = (at: string, timeZone: string) => {
  const [h, m] = clock(at, timeZone).split(':').map(Number);
  return Number(h) + Number(m) / 60;
};
export const duration = (minutes: number) =>
  `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, '0')}m`;
// A local date and time as a UTC instant.
// ponytail: can be an hour out within an hour of a DST change; fine for "has the window ended".
export const instant = (date: string, time: string, timeZone: string) => {
  const guess = new Date(`${date}T${time}:00Z`);
  const local = Date.parse(
    `${localDate(guess, timeZone)}T${clock(guess, timeZone)}:00Z`,
  );
  return new Date(2 * guess.getTime() - local).toISOString();
};

// The days from start to end, inclusive.
export const span = (start: string, end: string) => {
  const dates: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date);
  return dates;
};

// Runs of days read as spans and the month shows where it changes: "Tue 13 – Thu 15 & Sat 17 Oct".
export const datesLabel = (dates: string[]) => {
  const runs: [string, string][] = [];
  for (const date of dates) {
    const run = runs.at(-1);
    if (run && addDays(run[1], 1) === date) run[1] = date;
    else runs.push([date, date]);
  }
  const day = (date: string, next?: string) =>
    next && month(next) === month(date)
      ? `${weekday(date)} ${dayOfMonth(date)}`
      : shortDate(date);
  const parts = runs.map(([start, end], i) => {
    const next = runs[i + 1]?.[0];
    return start === end
      ? day(start, next)
      : `${day(start, end)} – ${day(end, next)}`;
  });
  const last = parts.pop() ?? '';
  return parts.length ? `${parts.join(', ')} & ${last}` : last;
};

// "22 Sep", with the year when it isn't this year's.
export const dayMonth = (date: string, today: string) =>
  `${dayOfMonth(date)} ${month(date)}${date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${date.slice(0, 4)}`}`;
export const monthLabel = (date: string, today: string) =>
  `${longMonthFormat.format(noon(date))}${date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${date.slice(0, 4)}`}`;

// "Updated just now", then "Updated 5 minutes ago".
export const updatedText = (at: string, now: Date) => {
  const minutes = Math.floor((now.getTime() - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'Updated just now';
  const [n, unit] =
    minutes < 60
      ? [minutes, 'minute' as const]
      : minutes < 1440
        ? [Math.floor(minutes / 60), 'hour' as const]
        : [Math.floor(minutes / 1440), 'day' as const];
  return `Updated ${new Intl.RelativeTimeFormat('en-GB').format(-n, unit)}`;
};

// Display units; the API and stored preferences stay in °C and km/h.
export type Units = { temperature: '°C' | '°F'; wind: 'km/h' | 'mph' };
export const METRIC: Units = { temperature: '°C', wind: 'km/h' };
// ponytail: the US reads °F and mph, the UK °C and mph, everywhere else metric. Add regions as riders ask.
export const regionUnits = (locale: string): Units => {
  const region = new Intl.Locale(locale).maximize().region;
  return {
    temperature: region === 'US' ? '°F' : '°C',
    wind: region === 'US' || region === 'GB' ? 'mph' : 'km/h',
  };
};
// From the whole °C, so °F always matches what °C would show (10–11°C reads 50–52°F).
export const degrees = (c: number, u: Units) =>
  Math.round(u.temperature === '°F' ? Math.round(c) * 1.8 + 32 : c);
const speedValue = (kph: number, u: Units) =>
  Math.round(u.wind === 'mph' ? kph * 0.621371 : kph);
export const speed = (kph: number, u: Units) =>
  `${speedValue(kph, u)} ${u.wind}`;

export type DistanceUnit = 'km' | 'mi';
// Distances are typed as text and validated like the design's form.
export const MI = 1.609344;
const NUMBER = /^\d*\.?\d+$/;
export const oneDecimal = (x: number) => String(Math.round(x * 10) / 10);

export const validateRange = (from: string, to: string, unit: DistanceUnit) => {
  const k = unit === 'mi' ? MI : 1;
  const check = (raw: string) => {
    const v = raw.trim();
    if (v === '') return 'Enter a distance.';
    if (v.startsWith('-')) return "Can't be below 0.";
    return NUMBER.test(v) ? null : 'Use numbers only, for example 15 or 22.5.';
  };
  let fromError = check(from);
  let toError = check(to);
  const f = Number.parseFloat(from);
  const t = Number.parseFloat(to);
  if (!toError && t <= 0) toError = 'Must be more than 0.';
  if (!toError && t * k > 400.0001)
    toError = `Can be up to ${unit === 'mi' ? '248.5 mi' : '400 km'}.`;
  if (!fromError && !toError && f > t) fromError = "Can't be more than To.";
  return {
    fromError,
    toError,
    km: fromError || toError ? null : ([f * k, t * k] as [number, number]),
  };
};

export const convert = (
  value: string,
  from: DistanceUnit,
  to: DistanceUnit,
) => {
  if (!NUMBER.test(value.trim())) return value;
  const km = Number.parseFloat(value) * (from === 'mi' ? MI : 1);
  return oneDecimal(to === 'mi' ? km / MI : km);
};

export const scaleMaxKm = (km: [number, number] | null) =>
  Math.max(120, km ? Math.ceil((km[1] * 1.15) / 10) * 10 : 0);
export const unitLabel = (km: number, unit: DistanceUnit) =>
  `${oneDecimal(unit === 'mi' ? km / MI : km)} ${unit}`;
