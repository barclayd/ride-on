// The shortlist panel's text, from the library and `POST /recommendations` (docs/api.md). Pure, so it
// runs in tests; panel.tsx turns it into markup. Formats follow design/gen/proto-logic.js.

import { NO_FORECAST, SKY_NAMES, wetText } from '@ride-on/core/conditions';
import {
  addDays,
  clock,
  degrees,
  localDate,
  longWeekday,
  speed,
  weekday,
} from '@ride-on/core/format';
import { isGold, scoreWord } from '@ride-on/core/score';
import type * as Core from '@ride-on/core/types';
import type { LibraryRoute } from './library.ts';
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
export type Recommendations = {
  generatedAt: string;
  timeZone: string;
  days: DaySummary[];
  recommendation: {
    routeId: string;
    kind: 'best_pick' | 'best_available';
  } | null;
  rankings: Ranking[];
  unranked: Ranking[];
  weather: {
    retrieval: { latestAt: string | null } | null;
    attribution: { text: string; url: string }[];
  } | null;
  resolvedPreferences?: Core.Preferences;
  preferenceLevels?: Core.Levels;
};

export const rankingOf = (recs: Recommendations | null, id: string) =>
  [...(recs?.rankings ?? []), ...(recs?.unranked ?? [])].find(
    ({ routeId }) => routeId === id,
  );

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

export const verdictLine = ({
  verdict,
  best,
}: Ranking): { text: string; tone: Tone } => {
  if (verdict.status === 'below_minimums')
    return { text: 'Below your minimums', tone: 'low' };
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

/** Today, Tomorrow, or the weekday, against when the recommendations were made. */
export const dayName = (date: string, recs: Recommendations) => {
  const today = localDate(recs.generatedAt, recs.timeZone);
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  return longWeekday(date);
};

export const span = (best: Best, recs: Recommendations) =>
  `${clock(best.departureAt, recs.timeZone)} → ~${clock(best.finishAt, recs.timeZone)}`;

export const temps = ({ temperatureC: t }: Conditions, u: Show) => {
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

export const chips = (c: Conditions, u: Show): Chip[] => {
  const [t, w, wet] = [temps(c, u), wind(c, u), wetText(c)];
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

export type BestCard = {
  id: string;
  /** Best available: every ride goes past a limit, or couldn't be checked against one. */
  pick: 'Best pick' | 'Best available';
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
  return [
    { title: 'Shortlist', rows: found.filter(listed) },
    { title: 'Library', rows: found.filter((row) => !listed(row)) },
  ]
    .filter(({ rows }) => rows.length)
    .map((section) => ({
      ...section,
      count: `${section.rows.length} route${section.rows.length === 1 ? '' : 's'}`,
    }));
};

export type PanelInput = {
  routes: LibraryRoute[];
  shortlist: string[];
  recs: Recommendations | null;
  /** Shortlisted routes waiting on their first forecast. */
  checking: ReadonlySet<string>;
  /** The forecast for `checking` failed. */
  recsFailed: boolean;
  query: string;
  units: Show;
};

export type Panel = {
  best: BestCard | null;
  rows: Row[];
  doesntFit: DoesntFit[];
  library: LibraryRow[];
  count: string;
  libraryCount: string;
  footer: {
    updated: string;
    attribution: { text: string; url: string }[];
  } | null;
};

/** Everything the panel shows, in the prototype's order: best pick, shortlist, doesn't fit, library. */
export const panel = ({
  routes,
  shortlist,
  recs,
  checking,
  recsFailed,
  query,
  units,
}: PanelInput): Panel => {
  const byId = new Map(routes.map((route) => [route.id, route]));
  const name = (id: string, fallback = '') => byId.get(id)?.name ?? fallback;
  const q = query.trim().toLowerCase();
  const match = (id: string, fallback?: string) =>
    !q || name(id, fallback).toLowerCase().includes(q);
  const listed = new Set(shortlist);
  const ranked = (recs?.rankings ?? []).filter(
    (r) => listed.has(r.routeId) && r.best,
  );
  const top =
    ranked.find((r) => r.routeId === recs?.recommendation?.routeId) ??
    ranked[0];
  const best: BestCard | null =
    recs && top?.best && match(top.routeId, top.routeName)
      ? {
          id: top.routeId,
          pick:
            recs.recommendation?.kind === 'best_available' ||
            top.verdict.status === 'below_minimums'
              ? 'Best available'
              : 'Best pick',
          day: dayName(top.best.date, recs),
          name: name(top.routeId, top.routeName),
          dep: span(top.best, recs),
          facts: `↔ ${distance(top.distanceM, units)}${climb(top.ascentM, units)}`,
          score: Math.round(top.best.score),
          gold: isGold(top.best.score),
          word: scoreWord(top.best.score),
          chips: chips(top.best.conditions, units),
          verdict: verdictLine(top),
        }
      : null;

  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const r of ranked) {
    seen.add(r.routeId);
    if (r === top || !r.best || !recs || !match(r.routeId, r.routeName))
      continue;
    const by = r.best.scoreChange?.by ?? 0;
    rows.push({
      id: r.routeId,
      name: name(r.routeId, r.routeName),
      score: String(Math.round(r.best.score)),
      gold: isGold(r.best.score),
      delta: by > 0 ? `▲ ${by}` : by < 0 ? `▼ ${-by}` : '',
      l1: `${scoreWord(r.best.score)} · ${span(r.best, recs)}`,
      l2: [
        distance(r.distanceM, units),
        ...conditionsLine(r.best.conditions, units),
      ].join(' · '),
      below:
        r.verdict.status === 'below_minimums'
          ? `Below your minimums: ${r.best.standards.failures.map((failure) => failureText(failure, units)).join(', ')}`
          : '',
    });
  }
  const doesntFit: DoesntFit[] = [];
  for (const r of recs?.unranked ?? []) {
    if (!listed.has(r.routeId)) continue;
    seen.add(r.routeId);
    if (!match(r.routeId, r.routeName)) continue;
    if (r.verdict.status === 'doesnt_fit')
      doesntFit.push({
        id: r.routeId,
        name: name(r.routeId, r.routeName),
        facts: `${distance(r.distanceM, units)}${climb(r.ascentM, units)}`,
        reason: r.verdict.reason,
      });
    else
      rows.push({
        id: r.routeId,
        name: name(r.routeId, r.routeName),
        score: '–',
        gold: false,
        delta: '',
        l1:
          r.verdict.code === 'missing_elevation'
            ? 'Elevation unavailable'
            : r.verdict.reason,
        l2: distance(r.distanceM, units),
        below: '',
      });
  }
  // Shortlisted but not in the answer yet: just added, or the forecast failed.
  for (const id of shortlist) {
    const route = byId.get(id);
    if (seen.has(id) || !route || !match(id)) continue;
    if (!checking.has(id) && recs) continue;
    rows.push({
      id,
      name: route.name,
      score: '–',
      gold: false,
      delta: '',
      l1: recsFailed ? "Couldn't check the forecast" : 'Checking the forecast…',
      l2: distance(route.distanceM, units),
      below: '',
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
  const retrieved = recs?.weather?.retrieval?.latestAt;
  return {
    best,
    rows,
    doesntFit,
    library,
    count: `${shortlist.length} of ${MAX}`,
    libraryCount: `${rest} route${rest === 1 ? '' : 's'}`,
    footer: recs && {
      updated: `Updated ${clock(recs.generatedAt, recs.timeZone)}${retrieved ? ` · forecast retrieved ${clock(retrieved, recs.timeZone)}` : ''}`,
      attribution: recs.weather?.attribution ?? [],
    },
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

/** The seven days from today (SPEC §8), blank until the forecast is in, and one sentence that sums them up. */
export const strip = (
  days: DaySummary[],
  selected: string | null,
  today: string,
): { tiles: DayTile[]; summary: string } => {
  const dates = days.length
    ? days.map((day) => day.date)
    : Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const best = days.find((day) => day.date === bestDay(days));
  const showing = selected && days.length ? longWeekday(selected) : null;
  return {
    tiles: dates.map((date, i) => dayTile(date, days[i], selected)),
    summary: [
      best?.quality != null &&
        `Best day: ${longWeekday(best.date)}, ${Math.round(best.quality)}.`,
      showing && `Showing ${showing}.`,
    ]
      .filter(Boolean)
      .join(' '),
  };
};
