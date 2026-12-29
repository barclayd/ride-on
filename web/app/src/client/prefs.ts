// Preferences and Pause (SPEC §7.4, §7.5): what each control shows, and the patch it saves. Pure, so it
// runs in tests; prefs.tsx turns it into markup. The limits follow the iPhone app's.

import { degrees, MI, shortDate } from '@ride-on/core/format';
import type { components, paths } from '../../../../api/contracts/client';
import { type Show, speedIn } from './units.ts';
import type { Conditions, Recommendations } from './view.ts';

export type User = components['schemas']['UserResponse']['user'];
type Update =
  paths['/users/me']['patch']['requestBody']['content']['application/json'];
export type Patch = NonNullable<Update['settings']>;
export type Preferences = User['settings']['preferences'];
export type Floor = NonNullable<
  Preferences['minimumStandards']['minimumTemperature']
>;

/** The preferences' own page, the two that open from it, and Edit Library. */
export type Page = 'home' | 'temperature' | 'wind' | 'library';
const PAGES: Record<string, Page> = {
  '/preferences': 'home',
  '/preferences/temperature': 'temperature',
  '/preferences/wind': 'wind',
  '/library': 'library',
};
export const pageOf = (path: string): Page | null => PAGES[path] ?? null;
export const pathOf = (page: Page) =>
  Object.keys(PAGES).find((path) => PAGES[path] === page) ?? '/preferences';

type Values = Record<string, unknown>;
// Replaced as they are: half of a new range and half of the old one is neither.
const WHOLE = new Set(['distance', 'minimumTemperature', 'window']);
const isValues = (value: unknown): value is Values =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const merge = (base: Values, patch: Values): Values =>
  Object.entries(patch).reduce((all, [key, value]) => {
    const old = all[key];
    return {
      // biome-ignore lint/performance/noAccumulatingSpread: a patch holds a few keys.
      ...all,
      [key]:
        isValues(value) && isValues(old) && !WHOLE.has(key)
          ? merge(old, value)
          : value,
    };
  }, base);

/** Two changes as one, the later one winning. */
export const joinPatches = (first: Patch, second: Patch): Patch =>
  merge(first, second);

/** The profile as it reads once the patch is saved. */
export const applyPatch = (user: User, patch: Patch): User => {
  const { preferenceLevels, weatherProviderId, ...settings } = patch;
  return {
    ...user,
    weatherProviderId: weatherProviderId ?? user.weatherProviderId,
    preferenceLevels: { ...user.preferenceLevels, ...preferenceLevels },
    settings: merge(user.settings, settings) as User['settings'],
  };
};

/** Units only change how figures read, so they never need new scores. */
const scoring = (key: string) => key !== 'display' && key !== 'units';
export const rescores = (patch: Patch) => Object.keys(patch).some(scoring);

/** What an answer's scores depend on: the rider, their settings and the shortlist's lines. */
export const scoringKey = (user: User, routeKeys: string[]) =>
  JSON.stringify([
    user.id,
    user.weatherProviderId,
    user.preferenceLevels,
    Object.entries(user.settings).filter(([key]) => scoring(key)),
    routeKeys.toSorted(),
  ]);

/** `resumesAt` is the API's: the browser compares against it and never works it out (SPEC §7.5). */
export const isPaused = (user: Pick<User, 'pause'> | null, now: Date) =>
  !!user?.pause &&
  (user.pause.resumesAt === null || now < new Date(user.pause.resumesAt));

export const pausedText = (until: string | null) => ({
  title: `Ride On is paused until ${until ? shortDate(until) : 'you turn it back on'}`,
  text: `No forecasts, scores or alerts until ${until ? 'then' : 'you resume'}. Your routes stay here to browse.`,
});

export const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));

export const COLDEST = { low: -10, high: 20, none: -1 } as const;
export const HOTTEST = { low: 15, high: 40, none: 1 } as const;
type Limits = { low: number; high: number; none: -1 | 1 };

/** One step of a limit. Past its open end it's None, and the first step back starts at that end. */
export const stepLimit = (
  value: number | null,
  by: -1 | 1,
  { low, high, none }: Limits,
) => {
  if (value === null) return by === none ? null : none < 0 ? low : high;
  const next = Math.round(value) + by;
  if (by === none && (next < low || next > high)) return null;
  return clamp(next, low, high);
};

/** The coldest a ride may be in each month, January first; null has no limit. */
export const monthsOf = (floor: Floor | null | undefined): (number | null)[] =>
  Array.from({ length: 12 }, (_, i) =>
    !floor
      ? null
      : floor.kind === 'fixed'
        ? floor.valueC
        : (floor.valuesC[String(i + 1)] ?? floor.fallbackC ?? null),
  );
export const fixedFloor = (valueC: number | null): Floor | null =>
  valueC === null ? null : { kind: 'fixed', valueC };
/** All twelve months, so a month without a limit is one the rider chose to leave out. */
export const monthlyFloor = (months: (number | null)[]): Floor => ({
  kind: 'monthly',
  valuesC: Object.fromEntries(
    months.flatMap((value, i) => (value === null ? [] : [[i + 1, value]])),
  ),
  fallbackC: null,
});
/** Back to one limit: this month's, or the lowest of the rest when it has none. */
export const oneFloor = (months: (number | null)[], month: number) => {
  const set = months.filter((value) => value !== null);
  return fixedFloor(months[month] ?? (set.length ? Math.min(...set) : null));
};

export const NO_GUST_LIMIT = 80;
export const GUSTS = { low: 20, high: NO_GUST_LIMIT };
export const COMFORT = { low: 5, high: 40 };

export const SPEEDS = { low: 5, high: 50 };
/** One km/h or one whole mph faster or slower, whichever the rider reads. */
export const stepSpeed = (kph: number, by: -1 | 1, u: Show) => {
  const unit = u.wind === 'mph' ? MI : 1;
  const next = (Math.round(kph / unit) + by) * unit;
  return Math.round(clamp(next, SPEEDS.low, SPEEDS.high) * 100) / 100;
};

/** The distance slider: steps of 5 km or 5 miles, to 100 or as far as the rider's own range goes. */
export const distanceScale = (
  range: { minKm: number; maxKm: number },
  u: Show,
) => {
  const unit = u.distance === 'mi' ? MI : 1;
  const from = Math.round(range.minKm / unit);
  const to = Math.round(range.maxKm / unit);
  const far = Math.floor(400 / unit);
  const high = Math.min(far, Math.max(100, Math.ceil(to / 50) * 50));
  return {
    from,
    to,
    high,
    text: `${from}–${to} ${u.distance}`,
    /** Back in km, as it's saved. */
    range: (a: number, b: number) => ({
      minKm: Math.round(a * unit * 100) / 100,
      maxKm: Math.min(400, Math.round(b * unit * 100) / 100),
    }),
  };
};
export const FIRST_DISTANCE = (u: Show) =>
  u.distance === 'mi'
    ? { minKm: 20 * MI, maxKm: 40 * MI }
    : { minKm: 30, maxKm: 60 };

const pad = (value: number) => String(value).padStart(2, '0');
export const minutes = (time: string) =>
  Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const time = (at: number) =>
  `${pad(Math.floor(at / 60))}:${pad(at % 60)}`;
const GAP = 60;
/** The earliest start and latest finish a rider can choose. */
export const EARLIEST = 5 * 60;
export const LATEST = 21 * 60;
const TIMES = Array.from({ length: (LATEST - EARLIEST) / 15 + 1 }, (_, i) =>
  time(EARLIEST + i * 15),
);
export type Window = { start: string; end: string };
const withOwn = (times: string[], own: string) =>
  times.includes(own) ? times : [...times, own].toSorted();
/** Times to leave after and be back by: every quarter of an hour, and the rider's own. */
export const leaveTimes = (own: string) =>
  withOwn(
    TIMES.filter((t) => minutes(t) <= LATEST - GAP),
    own,
  );
export const backTimes = (own: string) =>
  withOwn(
    TIMES.filter((t) => minutes(t) >= EARLIEST + GAP),
    own,
  );
/** Moving one end moves the other when there'd be less than an hour between them. */
export const leaveAt = (window: Window, start: string): Window => ({
  start,
  end: time(Math.max(minutes(window.end), minutes(start) + GAP)),
});
export const backBy = (window: Window, end: string): Window => ({
  start: time(Math.min(minutes(window.start), minutes(end) - GAP)),
  end,
});

export type Option = { value: string; label: string };
const OTHER = 'custom';
/** The menu's choices, and the rider's own value when it isn't one of them. */
export const optionsWith = (options: Option[], value: string, label: string) =>
  options.some((option) => option.value === value)
    ? options
    : [...options, { value, label }];
export const SUNSHINE: Option[] = [
  { value: 'dont-mind', label: "Don't Mind" },
  { value: 'nice', label: 'Nice to Have' },
  { value: 'important', label: 'Important' },
];
export const RAIN: Option[] = [
  { value: 'dont-mind', label: "Don't Mind" },
  { value: 'light-ok', label: 'Light Rain Is OK' },
  { value: 'avoid', label: 'Avoid Rain' },
];
export const CLIMBING: Option[] = [
  { value: 'flatter', label: 'Flatter' },
  { value: 'neutral', label: 'No Preference' },
  { value: 'hillier', label: 'Hillier' },
];
export const RECENT: Option[] = [
  { value: 'neutral', label: 'No Preference' },
  { value: 'prefer-variety', label: 'Prefer Variety' },
];
export const levelOptions = (options: Option[], value: string) =>
  optionsWith(options, value, value === OTHER ? 'Custom' : value);
/** `any`, or a whole percentage: the API keeps a fraction. */
export const ANY = 'any';
export const rainValue = (probability: number | null | undefined) =>
  probability == null ? ANY : String(Math.round(probability * 100));
export const rainOptions = (value: string) =>
  optionsWith(
    [
      { value: ANY, label: 'Any' },
      ...[20, 40, 60, 80].map((n) => ({ value: String(n), label: `${n}%` })),
    ],
    value,
    `${value}%`,
  );
export const stepOptions = (value: number) =>
  optionsWith(
    [15, 30, 60].map((n) => ({ value: String(n), label: `${n} min` })),
    String(value),
    `${value} min`,
  );

export const degreeText = (value: number | null, u: Show) =>
  value === null ? 'None' : `${degrees(value, u)}°`;
export const rangeText = (low: number, high: number, u: Show) =>
  `${degrees(low, u)}–${degrees(high, u)}°`;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
/** One bar for each month's limit. */
export const monthBars = (months: (number | null)[], u: Show) =>
  months.map((value, i) => {
    const name = MONTHS[i] ?? '';
    return {
      name: name.slice(0, 1),
      short: name.slice(0, 3),
      text: value === null ? '–' : degreeText(value, u),
      label: `${name}, ${value === null ? 'no limit' : `${degrees(value, u)} degrees`}`,
      height: value === null ? 3 : 8 + Math.max(0, value + 10) * 1.8,
    };
  });
/** Never Colder Than's value on the first page. */
export const floorText = (
  floor: Floor | null | undefined,
  month: number,
  u: Show,
) => {
  const months = monthsOf(floor);
  const text = degreeText(months[month] ?? null, u);
  return floor?.kind === 'monthly'
    ? `${text} in ${monthBars(months, u)[month]?.short}`
    : text;
};

// The temperature ramp's own scale, −5° to 35° (design/system: ConditionPalette on iOS).
export const RAMP = { low: -5, high: 35 };
const STOPS: [number, [number, number, number]][] = [
  [-5, [13, 38, 140]],
  [4, [102, 178, 255]],
  [14, [52, 199, 89]],
  [21, [255, 204, 0]],
  [27, [255, 149, 0]],
  [33, [255, 59, 48]],
];
const rampPercent = (c: number) =>
  Math.round(
    clamp(((c - RAMP.low) / (RAMP.high - RAMP.low)) * 100, 0, 100) * 10,
  ) / 10;
export const RAMP_GRADIENT = `linear-gradient(90deg, ${STOPS.map(([c, rgb]) => `rgb(${rgb.join(', ')}) ${rampPercent(c)}%`).join(', ')})`;
export const rampColour = (c: number) => {
  const at = clamp(c, RAMP.low, STOPS.at(-1)?.[0] ?? RAMP.high);
  const i = Math.max(
    1,
    STOPS.findIndex(([stop]) => at <= stop),
  );
  const [from, a] = STOPS[i - 1] ?? [0, [0, 0, 0]];
  const [to, b] = STOPS[i] ?? [1, [0, 0, 0]];
  const t = (at - from) / (to - from);
  return `rgb(${a.map((v, n) => Math.round(v + ((b[n] ?? v) - v) * t)).join(', ')})`;
};

type Ride = { id: string; name: string; conditions: Conditions };
/** The scored rides, best first, as both "How Your Routes Fit" lists show them. */
const rides = (recs: Recommendations | null): Ride[] =>
  (recs?.rankings ?? [])
    .flatMap(({ routeId, routeName, best }) =>
      best ? [{ routeId, routeName, best }] : [],
    )
    .toSorted((a, b) => b.best.score - a.best.score)
    .slice(0, 7)
    .map(({ routeId, routeName, best }) => ({
      id: routeId,
      name: routeName,
      conditions: best.conditions,
    }));

/** Each route's temperatures against the ideal range, on the ramp's scale. */
export const temperatureFits = (
  recs: Recommendations | null,
  ideal: { comfortMinC: number; comfortMaxC: number },
  u: Show,
) =>
  rides(recs).flatMap(({ id, name, conditions: { temperatureC } }) => {
    if (!temperatureC) return [];
    const { minimum, maximum } = temperatureC;
    const under = degrees(ideal.comfortMinC, u) - degrees(minimum, u);
    const over = degrees(maximum, u) - degrees(ideal.comfortMaxC, u);
    return [
      {
        id,
        name,
        ideal: [
          rampPercent(ideal.comfortMinC),
          100 - rampPercent(ideal.comfortMaxC),
        ] as const,
        span: [rampPercent(minimum), 100 - rampPercent(maximum)] as const,
        background: `linear-gradient(90deg, ${rampColour(minimum)}, ${rampColour(maximum)})`,
        ok: under <= 0 && over <= 0,
        text:
          under > 0
            ? `${under}° under`
            : over > 0
              ? `${over}° over`
              : 'In range',
      },
    ];
  });

/** Each route's wind against the gust limit first, then the comfort for the wind it mostly has. */
export const windFits = (
  recs: Recommendations | null,
  { head, cross, gust }: { head: number; cross: number; gust: number | null },
  u: Show,
) =>
  rides(recs).flatMap(({ id, name, conditions }) => {
    const mean = conditions.averageWindSpeedKph;
    const gusts = conditions.maximumGustKph;
    if (mean === null) return [];
    const [mostly] = Object.entries(
      conditions.windDistanceFractions ?? {},
    ).toSorted((a, b) => b[1] - a[1]);
    const limit =
      mostly?.[0] === 'headwind'
        ? head
        : mostly?.[0] === 'crosswind'
          ? cross
          : null;
    const gusty = gusts !== undefined && gust !== null && gusts > gust;
    const over = gusty
      ? speedIn(gusts, u) - speedIn(gust, u)
      : limit === null
        ? 0
        : speedIn(mean, u) - speedIn(limit, u);
    return [
      {
        id,
        name,
        sub: gusty
          ? `Gusts ${speedIn(gusts, u)} ${u.wind}`
          : `${speedIn(mean, u)} ${u.wind}${gusts === undefined ? '' : ` · gusts ${speedIn(gusts, u)} ${u.wind}`}`,
        ok: over <= 0,
        text: over > 0 ? `${over} over` : 'In range',
      },
    ];
  });

/** The wind dial: 150, 146 is the rider, and 2.4 units is 1 km/h (design/gen/proto-logic.js, dial()). */
export const DIAL = { x: 150, y: 146, k: 2.4, gust: 50 };
export type Envelope = { head: number; cross: number; gust: number | null };
export type Grab = 'head' | 'cross' | 'gust';
/** The edge under the pointer, from the rider's place on the dial; null when it's near none of them. */
export const grab = (x: number, y: number, wind: Envelope): Grab | null => {
  const { k, gust } = DIAL;
  const reach: [Grab, number][] = [
    ['head', Math.hypot(x, y + wind.head * k)],
    ['cross', Math.hypot(Math.abs(x) - wind.cross * k, y)],
    // The gust ring comes last: it's the biggest target, so it gives way.
    [
      'gust',
      wind.gust === null
        ? Number.POSITIVE_INFINITY
        : Math.abs(Math.hypot(x, y) - Math.min(wind.gust, gust) * k) + 6,
    ],
  ];
  const [nearest] = reach.toSorted((a, b) => a[1] - b[1]);
  return nearest && nearest[1] <= 30 ? nearest[0] : null;
};
/** The speed a dragged edge is at. */
export const dragged = (edge: Grab, x: number, y: number) => {
  const { k, gust } = DIAL;
  const kph = Math.round(
    (edge === 'head' ? -y : edge === 'cross' ? Math.abs(x) : Math.hypot(x, y)) /
      k,
  );
  return edge === 'gust'
    ? clamp(kph, GUSTS.low, gust)
    : clamp(kph, COMFORT.low, COMFORT.high);
};
