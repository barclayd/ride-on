// The shortlist panel's text, from the library and `POST /recommendations` (docs/api.md). Pure, so it
// runs in tests; panel.tsx turns it into markup. Formats follow design/gen/proto-logic.js.

import { NO_FORECAST, SKY_NAMES, wetText } from '@ride-on/core/conditions';
import {
  addDays,
  clock,
  span as datesBetween,
  datesLabel,
  degrees,
  localDate,
  longWeekday,
  shortDate,
  speed,
  weekday,
} from '@ride-on/core/format';
import { isGold, scoreWord } from '@ride-on/core/score';
import type * as Core from '@ride-on/core/types';
import type { LibraryRoute } from './library.ts';
import type { Plan, Planned } from './plans.ts';
import { climb, distance, height, type Show } from './units.ts';

/** Core's conditions; a ride whose forecast has gaps comes with nulls. */
export type Conditions = Partial<
  Omit<
    Core.Conditions,
    | 'temperatureC'
    | 'averageWindSpeedKph'
    | 'precipitationSummary'
    | 'skyConditionDistanceFractions'
  >
> & {
  temperatureC: { minimum: number; maximum: number } | null;
  averageWindSpeedKph: number | null;
  maximumPrecipitationProbability: number;
  precipitationSummary: string | null;
  skyConditionDistanceFractions: Record<string, number> | null;
  cloudCoverFraction?: { mean: number } | null;
};
type Failure = Pick<Core.Failure, 'limit' | 'actual'> & {
  standard: string;
  sections?: Core.Failure['sections'];
};
/** What the score is made of, each 0–100; null where the rider has no preference. */
export type Factor =
  | 'distance'
  | 'climbing'
  | 'sunshine'
  | 'temperature'
  | 'wind'
  | 'dryness'
  | 'clearSkies';
/** One start time, scored: the best one, or one of up to three alternatives. */
export type Best = Omit<
  Core.Departure,
  'conditions' | 'standards' | 'scoreChange' | 'rideHours'
> & {
  standards: {
    status: 'meets' | 'below' | 'unknown' | 'not_configured';
    failures: Failure[];
  };
  scoreChange: { by: number; changedAt?: string } | null;
  conditions: Conditions;
  rideHours?: { start: string; end: string; conditions: Conditions | null }[];
  factors?: Partial<Record<Factor, number | null>>;
  drawbacks?: string[];
  temperatureAssessment?: {
    idealRangeC: { minimum: number; maximum: number };
  } | null;
};
export type Ranking = {
  routeId: string;
  routeName: string;
  distanceM: number;
  /** Null until the route has elevation. */
  ascentM: number | null;
  /** Null without a preferred distance. */
  distanceFit?: {
    status: 'within_range' | 'below_range' | 'above_range';
  } | null;
  estimatedDurationMinutes?: number;
  effectiveWindow?: { start: string; end: string } | null;
  best: Best | null;
  alternatives?: Best[];
  verdict: {
    status: 'meets' | 'below_minimums' | 'doesnt_fit' | 'incomplete';
    code?: string;
    reason: string;
  };
};
/** One of the next seven days, whichever day was asked for (api/docs/planning-api.md, "Day tiles"). */
export type DaySummary = {
  date: string;
  availability: 'full' | 'partial' | 'none';
  availabilityReason: string;
  /** The score of that day's top ride; null when nothing could be scored. */
  quality: number | null;
  best: Pick<Best, 'standards'> | null;
  selected: boolean;
};
export type PlanningWindow = Core.Window | 'daylight';
export type Recommendations = {
  generatedAt: string;
  timeZone: string;
  minimumStandardsStatus?:
    | 'not_configured'
    | 'match_found'
    | 'unknown'
    | 'none_meet'
    | 'no_feasible_departure';
  days: DaySummary[];
  recommendation: {
    routeId: string;
    kind: 'best_pick' | 'best_available';
  } | null;
  rankings: Ranking[];
  unranked: Ranking[];
  weather: {
    retrieval: { latestAt: string | null } | null;
    attribution: Core.Attribution[];
    selectedProvider?: { id: string; name: string } | null;
    /** Asking before this gets the same forecast. */
    refreshAt?: string | null;
  } | null;
  /** The part of the day the answer is for. */
  riding?: { window: PlanningWindow };
  resolvedPreferences?: Core.Preferences;
  preferenceLevels?: Core.Levels;
};

export const rankingOf = (recs: Recommendations | null, id: string) =>
  [...(recs?.rankings ?? []), ...(recs?.unranked ?? [])].find(
    ({ routeId }) => routeId === id,
  );

/** Its credit is in Preferences. Every other provider's stays with the scores. */
export const MET_OFFICE = 'https://www.metoffice.gov.uk/';

/** A route's best ride, or one of the next three. */
export const rideOf = (
  recs: Recommendations | null,
  id: string,
  departure: number,
) => {
  const ranking = rankingOf(recs, id);
  return ranking?.alternatives?.[departure - 1] ?? ranking?.best ?? undefined;
};

/** Icon names; icons.tsx maps them to lucide SVGs. */
export type IconName =
  | 'thermometer'
  | 'wind'
  | 'sun'
  | 'cloudSun'
  | 'cloud'
  | 'cloudFog'
  | 'moon'
  | 'cloudMoon'
  | 'dropletOff'
  | 'cloudRain'
  | 'cloudDrizzle'
  | 'cloudSnow'
  | 'cloudHail'
  | 'cloudLightning';
export type Chip = { icon: IconName; text: string };
/** meets is the accent tick; close and low are the amber and grey warnings. */
export type Tone = 'meets' | 'close' | 'low';

export const MAX = 12;

const belowText = (best: Best | null, u: Show) =>
  [
    'Below your minimums',
    best?.standards.failures.map((f) => failureText(f, u)).join(', '),
  ]
    .filter(Boolean)
    .join(': ');

export const verdictLine = (
  { verdict, best }: Ranking,
  u: Show,
): { text: string; tone: Tone } => {
  if (verdict.status === 'below_minimums')
    return { text: belowText(best, u), tone: 'low' };
  if (best?.standards.status === 'unknown')
    return { text: "Couldn't check your minimums", tone: 'close' };
  const s = Math.round(best?.score ?? 0);
  return s >= 60
    ? { text: 'Meets your preferences', tone: 'meets' }
    : s >= 50
      ? { text: 'Close to your preferences', tone: 'close' }
      : { text: 'Not one for today', tone: 'low' };
};

/** Today where the browser is, before any forecast says which time zone counts. */
export const browserToday = () =>
  localDate(new Date(), new Intl.DateTimeFormat().resolvedOptions().timeZone);

/** Today, Tomorrow, or the weekday. A saved answer can be from an earlier day, so it counts from now. */
export const dayName = (date: string, today: string) => {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  return longWeekday(date);
};

export const span = (best: Best, recs: Recommendations) =>
  `${clock(best.departureAt, recs.timeZone)} → ~${clock(best.finishAt, recs.timeZone)}`;

export const temps = (
  { temperatureC: t }: Pick<Conditions, 'temperatureC'>,
  u: Show,
) => {
  if (!t) return null;
  const [lo, hi] = [degrees(t.minimum, u), degrees(t.maximum, u)];
  return lo === hi ? `${lo}°` : `${lo}–${hi}°`;
};

const wind = ({ averageWindSpeedKph: w }: Conditions, u: Show) =>
  w === null ? null : speed(w, u);

const SKY: Record<string, Chip | null> = {
  sunny: { icon: 'sun', text: SKY_NAMES.sunny },
  sunnyIntervals: { icon: 'cloudSun', text: SKY_NAMES.sunnyIntervals },
  cloudy: { icon: 'cloud', text: 'Cloudy' },
  overcast: { icon: 'cloud', text: 'Overcast' },
  obscured: { icon: 'cloudFog', text: 'Fog' },
  clearNight: { icon: 'moon', text: 'Clear' },
  partlyCloudyNight: { icon: 'cloudMoon', text: 'Partly cloudy' },
  // The rain chip already says it.
  precipitation: null,
};

/** The sky for most of the ride, when the provider reports one. */
export const sky = ({ skyConditionDistanceFractions: f }: Conditions) => {
  const [top] = Object.entries(f ?? {}).sort(([, a], [, b]) => b - a);
  return (top && SKY[top[0]]) ?? null;
};

const RAIN_ICON: Record<string, IconName> = {
  drizzle: 'cloudDrizzle',
  sleet: 'cloudSnow',
  snow: 'cloudSnow',
  hail: 'cloudHail',
  thunder: 'cloudLightning',
};

/** `failures`: a gust limit the ride goes past shows in place of the average wind. */
export const chips = (
  c: Conditions,
  u: Show,
  failures: Failure[] = [],
): Chip[] => {
  const gust = failures.find(({ standard }) => standard === 'maximumGustKph');
  const [t, w, wet] = [
    temps(c, u),
    gust ? failureText(gust, u) : wind(c, u),
    wetText(c),
  ];
  const list: (Chip | null)[] = [
    t ? { icon: 'thermometer', text: t } : null,
    w ? { icon: 'wind', text: w } : null,
    sky(c),
    wet
      ? {
          icon: RAIN_ICON[c.precipitationSummary ?? ''] ?? 'cloudRain',
          text: wet,
        }
      : { icon: 'dropletOff', text: 'Dry' },
  ];
  return list.filter((chip): chip is Chip => !!chip);
};

const conditionsLine = (c: Conditions, u: Show) =>
  [temps(c, u), wind(c, u), (wetText(c) ?? 'Dry').toLowerCase()].filter(
    Boolean,
  );

export const failureText = ({ standard, actual }: Failure, u: Show) => {
  switch (standard) {
    case 'maximumGustKph':
      return `gusts ${speed(actual, u)}`;
    case 'minimumTemperatureC':
      return `low of ${degrees(actual, u)}°`;
    case 'maximumTemperatureC':
      return `high of ${degrees(actual, u)}°`;
    case 'maximumPrecipitationRateMmH':
      return `rain ${actual.toFixed(1)} mm/h`;
    case 'maximumPrecipitationProbability':
      return `${Math.round(actual * 100)}% chance of rain`;
    default:
      return standard;
  }
};

/** Best available: every ride goes past a limit, or couldn't be checked against one. */
export type Pill = 'Planned' | 'Best pick' | 'Best available';
export type BestCard = {
  id: string;
  pick: Pill;
  day: string;
  name: string;
  dep: string;
  facts: string;
  score: number;
  gold: boolean;
  word: string;
  chips: Chip[];
  verdict: { text: string; tone: Tone };
};
export type Row = {
  id: string;
  name: string;
  score: string;
  gold: boolean;
  delta: string;
  l1: string;
  l2: string;
  below: string;
  /** On the first load `l1` is a placeholder: the pill says what's happening. */
  waiting?: boolean;
};
export type DoesntFit = {
  id: string;
  name: string;
  facts: string;
  reason: string;
};
export type LibraryRow = {
  id: string;
  name: string;
  facts: string;
  src: string;
};

const SOURCES: Record<string, string> = {
  'cycle-travel': 'cycle.travel',
  garmin: 'Garmin Connect',
  strava: 'Strava',
};

export const source = (route: LibraryRoute) =>
  route.source
    ? (SOURCES[route.source.providerId] ?? route.source.providerId)
    : 'GPX upload';

export const libraryFacts = (route: LibraryRoute, u: Show) => {
  const unpaved = route.surfaceSummary?.unpavedFraction;
  return [
    distance(route.distanceM, u),
    ...(route.ascentM === null ? [] : [height(route.ascentM, u)]),
    ...(unpaved == null ? [] : [`${Math.round(unpaved * 100)}% unpaved`]),
  ].join(' · ');
};

const routeCount = (n: number) => `${n} route${n === 1 ? '' : 's'}`;

/** Edit Library (SPEC §7.10): every route, A to Z, with where it is. */
export const editRows = (
  routes: LibraryRoute[],
  shortlist: string[],
  query: string,
  u: Show,
  plans: Plan[] = [],
) => {
  const q = query.trim().toLowerCase();
  const where = (route: LibraryRoute) => {
    const plan = plans.find(({ routeId }) => routeId === route.id);
    if (plan) return plannedFor(plan.date);
    return shortlist.includes(route.id) ? 'On your shortlist' : source(route);
  };
  return {
    count: routeCount(routes.length),
    rows: routes
      .filter((route) => route.name.toLowerCase().includes(q))
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((route) => ({
        id: route.id,
        name: route.name,
        facts: `${distance(route.distanceM, u)}${climb(route.ascentM, u)}`,
        where: where(route),
      })),
  };
};

/** Edit Library's one button. */
export const deleteText = (ticked: number) =>
  ticked
    ? `Delete ${ticked} Route${ticked === 1 ? '' : 's'}`
    : 'Choose routes to delete';

/** The question before deleting, and what goes and stays (SPEC §7.10). */
export const askText = (routes: LibraryRoute[], plans: Plan[] = []) => {
  const several = routes.length > 1;
  const plan = plans.find(({ routeId }) =>
    routes.some((route) => route.id === routeId),
  );
  const again =
    routes.some((route) => route.source?.providerId === 'cycle-travel') &&
    (several
      ? 'Routes from cycle.travel stay there, so you can add them again.'
      : 'It stays on cycle.travel, so you can add it again.');
  return {
    title: `Delete ${several ? routeCount(routes.length) : routes[0]?.name}?`,
    text: [
      `This removes ${several ? 'them' : 'it'} from Ride On on all your devices, and you can't undo it.`,
      plan &&
        (several
          ? 'Any plans for them go too.'
          : `Its plan for ${shortDate(plan.date)} goes too.`),
      again,
    ]
      .filter(Boolean)
      .join(' '),
  };
};

/** The routes while Ride On is paused (SPEC §7.5): still there to browse, with nothing scored. */
export const pausedRoutes = (
  routes: LibraryRoute[],
  shortlist: string[],
  query: string,
  u: Show,
) => {
  const q = query.trim().toLowerCase();
  const found = routes
    .filter((route) => route.name.toLowerCase().includes(q))
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((route) => ({
      id: route.id,
      name: route.name,
      facts: libraryFacts(route, u),
    }));
  const listed = (row: { id: string }) => shortlist.includes(row.id);
  return (
    [
      { title: 'Shortlist', rows: found.filter(listed) },
      { title: 'Library', rows: found.filter((row) => !listed(row)) },
    ]
      // The library is where routes are edited, so it stays when they're all on the shortlist.
      .filter(
        ({ title, rows }) =>
          rows.length || (title === 'Library' && !q && routes.length),
      )
      .map((section) => ({
        ...section,
        count: routeCount(section.rows.length),
      }))
  );
};

export type PanelInput = {
  routes: LibraryRoute[];
  shortlist: string[];
  recs: Recommendations | null;
  /** Shortlisted routes waiting on their first forecast. */
  checking: ReadonlySet<string>;
  /** The last ask failed. */
  recsFailed: boolean;
  /** An ask is on its way. */
  asking: boolean;
  /** `recs` came from the browser's storage and hasn't been refreshed yet. */
  saved: boolean;
  /** Other times to ride, when nothing fits the rider's own. */
  next: Core.NextWindows | null;
  /** They have their own day and window, so they leave the list's ranking (SPEC §7.9). */
  planned?: Planned[];
  now: Date;
  query: string;
  units: Show;
};

export type Banner = {
  icon: 'cloudOff' | 'alert';
  text: string;
  /** Opens Preferences. */
  action: string | null;
};
export type WindowCard = {
  kind: Core.NextWindow['kind'];
  name: string;
  score: number;
  when: string;
  ride: string;
  /** The one the API recommends, which isn't always the highest score. */
  first: boolean;
};

export type Panel = {
  /** What the last ask couldn't do, above everything else. */
  failed: string;
  banner: Banner | null;
  noFit: { text: string; windows: WindowCard[] } | null;
  best: BestCard | null;
  /** Planned rides, apart from the one on the card. */
  planned: Row[];
  rows: Row[];
  doesntFit: DoesntFit[];
  library: LibraryRow[];
  count: string;
  libraryCount: string;
  footer: {
    updated: string;
    attribution: Core.Attribution[];
  } | null;
};

const ago = (at: string, now: Date) => {
  const minutes = Math.floor((now.getTime() - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return minutes < 1440
    ? `${Math.floor(minutes / 60)}h ago`
    : `${Math.floor(minutes / 1440)}d ago`;
};

/** The time, with its day once that isn't today. */
const timeOn = (at: string, now: Date, timeZone: string) => {
  const day = localDate(at, timeZone);
  const from = day === localDate(now, timeZone) ? '' : `${weekday(day)} `;
  return `${from}${clock(at, timeZone)}`;
};

/** When the forecast behind the scores was retrieved, for Preferences. */
export const retrievedText = (recs: Recommendations | null, now: Date) => {
  const at = recs?.weather?.retrieval?.latestAt;
  return at ? timeOn(at, now, recs.timeZone) : null;
};

/** Couldn't refresh (board 4d), or nothing to show in its place yet. */
export const failedText = (recs: Recommendations | null, now: Date) => {
  if (!recs) return 'Forecast unavailable.';
  return `Forecast unavailable. Showing results from ${timeOn(recs.generatedAt, now, recs.timeZone)}.`;
};

/** The one thing to say about the whole shortlist (boards 4a and 4b, and the two that aren't drawn). */
export const banner = (
  recs: Recommendations | null,
  shortlist: string[],
): Banner | null => {
  if (!recs) return null;
  const day = recs.days.find(({ selected }) => selected);
  if (day?.availabilityReason === 'provider_unavailable')
    return {
      icon: 'cloudOff',
      text: `${recs.weather?.selectedProvider?.name ?? 'Your provider'} has no forecast for these days.`,
      action: 'Change forecast provider',
    };
  if (recs.minimumStandardsStatus === 'none_meet')
    return {
      icon: 'alert',
      text: 'Each of these rides goes past one of your limits. Here are the best available options.',
      action: 'Change Your Limits',
    };
  if (recs.minimumStandardsStatus === 'unknown')
    return {
      icon: 'cloudOff',
      text: "We couldn't confirm a ride within your limits because some forecasts are unavailable.",
      action: null,
    };
  const ranked = recs.rankings.filter(
    (r) => r.best && shortlist.includes(r.routeId),
  );
  return ranked.length &&
    ranked.every(({ distanceFit: fit }) => fit && fit.status !== 'within_range')
    ? {
        icon: 'alert',
        text: 'None of your selected rides is within your preferred distance range. These are the best options at other distances.',
        action: null,
      }
    : null;
};

/** Every shortlisted route needs longer than the rider's window, on each of the seven days (board 4c). */
export const nothingFits = (
  recs: Recommendations | null,
  shortlist: string[],
) => {
  const listed = [...(recs?.rankings ?? []), ...(recs?.unranked ?? [])].filter(
    ({ routeId }) => shortlist.includes(routeId),
  );
  return (
    listed.length > 0 &&
    listed.every(({ verdict }) => verdict.status === 'doesnt_fit')
  );
};

const partOf = ({ start, end }: Core.Window) => {
  if (end <= '12:00') return ' morning';
  if (start >= '17:00') return ' evening';
  return start >= '12:00' && end <= '17:00' ? ' afternoon' : '';
};

const windowName = ({ kind, window, date }: Core.NextWindow) => {
  if (kind === 'best_next_days') return 'Best in the next 6 days';
  const part = window === 'daylight' ? '' : partOf(window);
  return kind === 'tomorrow'
    ? `Tomorrow${part}`
    : `Next ${longWeekday(date)}${part}`;
};

const windowWhen = (
  { kind, date, window, effectiveWindow: fits }: Core.NextWindow,
  today: string,
  timeZone: string,
) => {
  if (kind === 'best_next_days')
    return `Any daylight, ${datesLabel(datesBetween(addDays(today, 1), addDays(today, 6)))}`;
  const times =
    window !== 'daylight'
      ? `${window.start}–${window.end}`
      : fits
        ? `${clock(fits.start, timeZone)}–${clock(fits.end, timeZone)}`
        : 'Daylight hours';
  return `${shortDate(date)} · ${times}${kind === 'same_weekday' ? ' · same as today' : ''}`;
};

/** The extension's `windowName`, `windowWhen` and `windowBest`, in the rider's units. */
export const windowCards = (
  { windows, recommendedKind, timeZone }: Core.NextWindows,
  u: Show,
  now: Date,
): WindowCard[] =>
  windows.map((w) => {
    const { score, routeName, departureAt, conditions } = w.best;
    const at = clock(departureAt, timeZone);
    return {
      kind: w.kind,
      name: windowName(w),
      score: Math.round(score),
      when: windowWhen(w, localDate(now, timeZone), timeZone),
      ride: `${routeName}, ${w.kind === 'best_next_days' ? `${shortDate(w.date)} ${at}` : `leave ${at}`} · ${[temps(conditions, u), (wetText(conditions) ?? 'Dry').toLowerCase()].filter(Boolean).join(' ')}`,
      first: w.kind === recommendedKind,
    };
  });

const noFitText = (window: PlanningWindow | undefined, offers: number) => {
  const times =
    window && window !== 'daylight'
      ? `${window.start}–${window.end} in daylight`
      : 'daylight hours';
  const offer = offers ? ` ${offers === 1 ? 'This' : 'These'} would work:` : '';
  return `Nothing on your shortlist fits ${times} in the next 7 days.${offer}`;
};

/** To the nearest five minutes, as it's an estimate. */
const needs = (minutes: number) => {
  const total = Math.max(5, Math.round(minutes / 5) * 5);
  const [h, m] = [Math.floor(total / 60), total % 60];
  return `Needs about ${[h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ')}`;
};

/** When an answer was made, and whose forecast it's from. */
export const footerOf = (
  recs: Recommendations,
  saved: boolean,
  now: Date,
): NonNullable<Panel['footer']> => ({
  updated: `Updated ${saved ? ago(recs.generatedAt, now) : clock(recs.generatedAt, recs.timeZone)}`,
  attribution: (recs.weather?.attribution ?? []).filter(
    ({ url }) => url !== MET_OFFICE,
  ),
});

export const plannedFor = (date: string) => `Planned for ${shortDate(date)}`;

/** The list's pick: the API's, or the next in its order if that ride is planned. */
export const pickOf = (
  { rankings, recommendation }: Recommendations,
  free: (id: string) => boolean,
): Recommendations['recommendation'] => {
  const rides = rankings.filter((r) => r.best && free(r.routeId));
  const named = rides.find((r) => r.routeId === recommendation?.routeId);
  const ride = named ?? rides[0];
  if (!ride) return null;
  const { status } = ride.verdict;
  const good = named
    ? recommendation?.kind === 'best_pick' && status !== 'below_minimums'
    : status === 'meets';
  return {
    routeId: ride.routeId,
    kind: good ? 'best_pick' : 'best_available',
  };
};

const plannedScore = ({ recs, routeId }: Planned) =>
  rankingOf(recs, routeId)?.best?.score ?? -1;
/** Soonest first, then the better ride. */
const inOrder = (planned: Planned[]) =>
  planned.toSorted(
    (a, b) => a.date.localeCompare(b.date) || plannedScore(b) - plannedScore(a),
  );
/** The forecast doesn't reach that day, so the answer has no routes in it. */
export const isTooFar = (recs: Recommendations | null, date: string) =>
  recs?.days.find((day) => day.date === date)?.availabilityReason ===
  'outside_forecast_horizon';
export const TOO_FAR = 'No forecast for this day yet';
/** Why a planned ride has no score. */
const plannedGap = ({ routeId, date, recs, missed }: Planned) => {
  if (isTooFar(recs, date)) return TOO_FAR;
  const verdict = rankingOf(recs, routeId)?.verdict;
  if (verdict) return gapText(verdict);
  return missed ? "Couldn't check the forecast" : 'Checking the forecast…';
};
const gapText = ({ code, reason }: Ranking['verdict']) =>
  code === 'missing_elevation' ? 'Elevation unavailable' : reason;

/** Everything the panel shows, in the prototype's order: best pick, planned, shortlist, doesn't fit, library. */
export const panel = ({
  routes,
  shortlist,
  recs,
  checking,
  recsFailed,
  asking,
  saved,
  next,
  planned = [],
  now,
  query,
  units,
}: PanelInput): Panel => {
  const none = nothingFits(recs, shortlist);
  const byId = new Map(routes.map((route) => [route.id, route]));
  const name = (id: string, fallback = '') => byId.get(id)?.name ?? fallback;
  const q = query.trim().toLowerCase();
  const match = (id: string, fallback?: string) =>
    !q || name(id, fallback).toLowerCase().includes(q);
  const listed = new Set(shortlist);
  const plans = inOrder(planned);
  const free = (id: string) =>
    listed.has(id) && !plans.some(({ routeId }) => routeId === id);
  const card = (
    answer: Recommendations | null,
    id: string,
    label: (best: Best) => Pick<BestCard, 'pick' | 'day'>,
  ): BestCard | null => {
    const r = rankingOf(answer, id);
    if (!answer || !r?.best || !match(id, r.routeName)) return null;
    return {
      id,
      ...label(r.best),
      name: name(id, r.routeName),
      dep: span(r.best, answer),
      facts: `↔ ${distance(r.distanceM, units)}${climb(r.ascentM, units)}`,
      score: Math.round(r.best.score),
      gold: isGold(r.best.score),
      word: scoreWord(r.best.score),
      chips: chips(r.best.conditions, units, r.best.standards.failures),
      verdict: verdictLine(r, units),
    };
  };
  const scoredRow = (r: Ranking, best: Best, l1: string): Row => ({
    id: r.routeId,
    name: name(r.routeId, r.routeName),
    score: String(Math.round(best.score)),
    gold: isGold(best.score),
    delta: '',
    l1,
    l2: [
      distance(r.distanceM, units),
      ...conditionsLine(best.conditions, units),
    ].join(' · '),
    below: r.verdict.status === 'below_minimums' ? belowText(best, units) : '',
  });

  // On its own day a planned ride leads the list, and the best pick goes back to being a row.
  const day = shownDay(recs);
  const lead = plans.find((p) => p.date === day && plannedScore(p) >= 0);
  const top = !lead && recs ? pickOf(recs, free) : null;
  const best = lead
    ? card(lead.recs, lead.routeId, () => ({
        pick: 'Planned',
        day: shortDate(lead.date),
      }))
    : top &&
      card(recs, top.routeId, ({ date }) => ({
        pick: top.kind === 'best_pick' ? 'Best pick' : 'Best available',
        day: dayName(date, localDate(now, recs?.timeZone ?? 'UTC')),
      }));
  const plannedRows = plans
    .filter((plan) => plan !== lead && match(plan.routeId))
    .map((plan): Row => {
      const { recs, routeId, date } = plan;
      const r = rankingOf(recs, routeId);
      return recs && r?.best
        ? scoredRow(r, r.best, `${shortDate(date)} · ${span(r.best, recs)}`)
        : {
            id: routeId,
            name: name(routeId),
            score: '–',
            gold: false,
            delta: '',
            l1: shortDate(date),
            l2: plannedGap(plan),
            below: '',
          };
    });

  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const r of recs?.rankings ?? []) {
    if (!r.best || !recs || !free(r.routeId)) continue;
    seen.add(r.routeId);
    if (r.routeId === top?.routeId || !match(r.routeId, r.routeName)) continue;
    const by = r.best.scoreChange?.by ?? 0;
    rows.push({
      ...scoredRow(
        r,
        r.best,
        `${scoreWord(r.best.score)} · ${span(r.best, recs)}`,
      ),
      delta: by > 0 ? `▲ ${by}` : by < 0 ? `▼ ${-by}` : '',
    });
  }
  const doesntFit: DoesntFit[] = [];
  for (const r of recs?.unranked ?? []) {
    if (!free(r.routeId)) continue;
    seen.add(r.routeId);
    if (!match(r.routeId, r.routeName)) continue;
    const facts = `${distance(r.distanceM, units)}${climb(r.ascentM, units)}`;
    if (r.verdict.status === 'doesnt_fit' && !none)
      doesntFit.push({
        id: r.routeId,
        name: name(r.routeId, r.routeName),
        facts,
        reason: r.verdict.reason,
      });
    else if (none)
      rows.push({
        id: r.routeId,
        name: name(r.routeId, r.routeName),
        score: '–',
        gold: false,
        delta: '',
        l1: r.estimatedDurationMinutes
          ? needs(r.estimatedDurationMinutes)
          : r.verdict.reason,
        l2: facts,
        below: '',
      });
    else
      rows.push({
        id: r.routeId,
        name: name(r.routeId, r.routeName),
        score: '–',
        gold: false,
        delta: '',
        l1: gapText(r.verdict),
        l2: distance(r.distanceM, units),
        below: '',
      });
  }
  // Shortlisted but not in the answer yet: the first load, just added, or the forecast failed.
  for (const id of shortlist) {
    const route = byId.get(id);
    if (seen.has(id) || !free(id) || !route || !match(id)) continue;
    if (!checking.has(id) && recs) continue;
    rows.push({
      id,
      name: route.name,
      score: '–',
      gold: false,
      delta: '',
      l1:
        recsFailed && !asking
          ? "Couldn't check the forecast"
          : 'Checking the forecast…',
      l2: `${distance(route.distanceM, units)}${recs ? '' : climb(route.ascentM, units)}`,
      below: '',
      ...(!recs && asking && { waiting: true }),
    });
  }

  const library = routes
    .filter((route) => !listed.has(route.id) && match(route.id))
    .map((route) => ({
      id: route.id,
      name: route.name,
      facts: libraryFacts(route, units),
      src: source(route),
    }));
  const rest = routes.length - shortlist.length;
  const windows = none && next ? windowCards(next, units, now) : [];
  return {
    failed: recsFailed ? failedText(recs, now) : '',
    banner: none ? null : banner(recs, shortlist),
    noFit: none
      ? { text: noFitText(recs?.riding?.window, windows.length), windows }
      : null,
    best,
    planned: plannedRows,
    rows,
    doesntFit,
    library,
    count: `${shortlist.length} of ${MAX}`,
    libraryCount: routeCount(rest),
    footer: recs && footerOf(recs, saved, now),
  };
};

/** A day the rider can choose: the API has a forecast for it, and a ride that fits. */
const canRide = (day: DaySummary) => day.availability !== 'none';

/** The day to show when the rider hasn't chosen one: the highest score, the earliest on a tie. */
export const bestDay = (days: DaySummary[]) => {
  const top = Math.max(...days.map((day) => day.quality ?? -1));
  return (
    days.find((day) => day.quality !== null && day.quality === top) ??
    days.find(canRide) ??
    days[0]
  )?.date;
};

/** `asked` if it's one of the days and can be chosen, or else the best day. */
export const dayToShow = (days: DaySummary[], asked: string | null) =>
  days.find((day) => day.date === asked && canRide(day))?.date ?? bestDay(days);

/** The forecast has moved on since these scores, or the ride they picked has already left. */
export const isDue = (recs: Recommendations, now: Date) => {
  const [first] = recs.rankings;
  const next = [recs.weather?.refreshAt, first?.best?.departureAt].flatMap(
    (at) => (at ? [Date.parse(at)] : []),
  );
  return Math.min(...next) <= now.getTime();
};

/** The one day these scores are for. */
export const shownDay = (recs: Recommendations | null) =>
  recs?.days.find((day) => day.selected)?.date;

/** `?day=` when it's a real date, so a mistyped link gets the best day and not an error. */
export const dayParam = (search: string) => {
  const day = new URLSearchParams(search).get('day') ?? '';
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) &&
    new Date(time).toISOString().slice(0, 10) === day
    ? day
    : null;
};

const NO_DATA: [string, string] = ['No data', 'Forecast unavailable'];

/** Even the day's top ride goes past the rider's rain chance limit. */
const rainedOut = ({ best }: DaySummary) =>
  !!best?.standards.failures.some(
    ({ standard }) => standard === 'maximumPrecipitationProbability',
  );

export type DayTile = {
  date: string;
  name: string;
  /** What a screen reader says. */
  label: string;
  /** The score, – without one, or why the day can't be chosen. Blank until the forecast is in. */
  text: string;
  kind: 'score' | 'rain' | 'off';
  gold: boolean;
  /** The bar, in px: 26 at 100, and a 3px stub without a score. */
  height: number;
  selected: boolean;
  /** The rides planned for it, each a dot in its route's colour. */
  dots?: string[];
};

const dayTile = (
  date: string,
  day: DaySummary | undefined,
  selected: string | null,
): DayTile => {
  const long = longWeekday(date);
  const tile: DayTile = {
    date,
    name: weekday(date),
    label: `${long}, checking the forecast`,
    text: '',
    kind: 'off',
    gold: false,
    height: 3,
    selected: !!day && date === selected,
  };
  if (!day) return tile;
  if (!canRide(day)) {
    const [text, why] = NO_FORECAST[day.availabilityReason] ?? NO_DATA;
    return { ...tile, text, label: `${long}, ${why}` };
  }
  if (rainedOut(day))
    return { ...tile, kind: 'rain', label: `${long}, rain past your limit` };
  if (day.quality === null)
    return { ...tile, kind: 'score', text: '–', label: `${long}, no score` };
  const score = Math.round(day.quality);
  return {
    ...tile,
    kind: 'score',
    text: String(score),
    label: `${long}, ${score}, ${scoreWord(score)}`,
    gold: isGold(score),
    height: Math.round(score * 0.26),
  };
};

/** The seven days from today (SPEC §8), blank until their forecast is in, and one sentence that sums them up. */
export const strip = (
  days: DaySummary[],
  selected: string | null,
  today: string,
  planned: { routeId: string; date: string; name: string }[] = [],
): { tiles: DayTile[]; summary: string } => {
  const best = days.find((day) => day.date === bestDay(days));
  const showing = selected && days.length ? longWeekday(selected) : null;
  return {
    tiles: datesBetween(today, addDays(today, 6)).map((date) => {
      const tile = dayTile(
        date,
        days.find((day) => day.date === date),
        selected,
      );
      const rides = planned.filter((plan) => plan.date === date);
      return rides.length
        ? {
            ...tile,
            label: `${tile.label}${rides.map(({ name }) => `, ${name} planned`).join('')}`,
            dots: rides.map(({ routeId }) => routeId),
          }
        : tile;
    }),
    summary: [
      best?.quality != null &&
        `Best day: ${longWeekday(best.date)}, ${Math.round(best.quality)}.`,
      showing && `Showing ${showing}.`,
    ]
      .filter(Boolean)
      .join(' '),
  };
};
