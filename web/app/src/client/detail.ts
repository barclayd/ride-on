// One route's text (SPEC §7.2), from the same answer the panel shows. Pure, so it runs in tests;
// detail.tsx turns it into markup. The forecast's wording is the extension's (`@ride-on/core`) and
// the factors' is the iOS app's (`RideBoardLoader.factors`).

import { approx, NAMED_WIND_KPH, SKY_NAMES } from '@ride-on/core/conditions';
import {
  clock,
  dayMonth,
  degrees,
  localDate,
  shortDate,
  speed,
  weekday,
} from '@ride-on/core/format';
import { type Rain, rainPanel } from '@ride-on/core/rain';
import { type Roads, roadHeadline, roadsPanel } from '@ride-on/core/roads';
import { isGold, scoreWord } from '@ride-on/core/score';
import {
  type TemperaturePanel,
  temperaturePanel,
} from '@ride-on/core/temperature';
import type {
  Attribution,
  Departure,
  Preferences,
  WindStretch,
} from '@ride-on/core/types';
import {
  compass,
  heading,
  type WindPanel,
  windPanel,
} from '@ride-on/core/wind';
import { type CalendarRide, googleUrl } from './calendar.ts';
import type { LibraryRoute } from './library.ts';
import { isPlanned, type PlanRow, planRow } from './plans.ts';
import { climb, distance, height, type Show, speedIn } from './units.ts';
import {
  type Best,
  type Chip,
  type Conditions,
  type Factor,
  failureText,
  isTooFar,
  type Pill,
  type Ranking,
  type Recommendations,
  rankingOf,
  rideOf,
  sky,
  span,
  TOO_FAR,
  type Tone,
  temps,
  verdictLine,
} from './view.ts';
import { type When, type WhenInput, whenOf } from './when.ts';

export type NoteIcon =
  | 'limit'
  | 'distance'
  | 'cloud'
  | 'temperature'
  | 'wind'
  | 'rain'
  | 'water';
export type StateIcon =
  | 'paused'
  | 'route'
  | 'waiting'
  | 'elevation'
  | 'window'
  | 'gap'
  | 'failed';
export type SkyShare = {
  kind: keyof typeof SKY_NAMES;
  name: string;
  share: number;
  text: string;
};
export type Hour = {
  time: string;
  sky: Chip | null;
  temperature: string;
  wind: string;
  gusts: string;
  rain: string;
};
export type Scored = {
  score: number;
  gold: boolean;
  word: string;
  /** The wind unit its table reads in. */
  windUnit: Show['wind'];
  verdict: { text: string; tone: Tone };
  sub: string;
  notes: { icon: NoteIcon; text: string }[];
  departures: {
    time: string;
    score: number;
    gold: boolean;
    selected: boolean;
  }[];
  start: string;
  finish: string;
  hours: Hour[];
  temperature: TemperaturePanel | null;
  rain: Rain | null;
  roads: (Roads & { attribution: Attribution | null }) | null;
  sky: { headline: Chip | null; shares: SkyShare[] } | null;
  wind:
    | (WindPanel & {
        title: string;
        /** For the compass; null when there's no one direction to point at. */
        from: number | null;
        speed: number;
        unit: Show['wind'];
      })
    | null;
  stretches: WindStretch[];
  factors: { name: string; score: number; text: string }[];
  why: string;
  calendar: { when: string; ride: CalendarRide; google: string };
};
export type Detail = {
  id: string;
  name: string;
  pick: Pill | null;
  dep: string;
  facts: string;
  metres: number;
  listed: boolean;
  /** Why there's no score, when there isn't one. */
  state: {
    icon: StateIcon;
    title: string;
    text: string;
    /** Looking for a start all day long might find one. */
    tryDaylight?: boolean;
  } | null;
  scored: Scored | null;
  /** Its days and window. Null when there's nothing to choose between. */
  when: When | null;
  /** The plan it has, and the button that makes or changes one. */
  plan: PlanRow | null;
  cycleTravel: string | null;
  /** It has a stored line, so there's a GPX file to download. */
  gpx: boolean;
};
export type DetailInput = {
  route: LibraryRoute;
  listed: boolean;
  /** The answer for the ride's own day and window. */
  recs: Recommendations | null;
  /** The list's pick, when the ride is on the list's day and window. Alone, any ride is the best. */
  pick: Recommendations['recommendation'];
  when: WhenInput | null;
  recsFailed: boolean;
  paused: boolean;
  /** 0 is the best start, 1–3 its alternatives. */
  departure: number;
  /** The date this route was last ridden, when there's ride history. */
  lastRidden: string | null;
  origin: string;
  units: Show;
};

/** Every figure core's panels read; a ride with a gap in its forecast shows without them. */
const complete = (best: Best): best is Best & Departure =>
  best.conditions.temperatureC !== null &&
  best.conditions.averageWindSpeedKph !== null;

const percent = (fraction: number) => Math.round(fraction * 100);
const sentenceCase = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

// The API's drawbacks are whole sentences. Ones about how the score was worked out stay out: penalty
// points are never shown (SPEC §7.2).
const DRAWBACKS: [RegExp, NoteIcon | null][] = [
  [/points|score|adjustment/i, null],
  [/distance range/i, 'distance'],
  [/^cloud/i, 'cloud'],
  [/wind|gust/i, 'wind'],
  [/cooler|warmer|temperature/i, 'temperature'],
  [/precipitation/i, 'rain'],
];

const notesOf = (
  best: Best,
  water: string | null,
  u: Show,
): Scored['notes'] => {
  const { failures } = best.standards;
  return [
    ...(failures.length
      ? [
          {
            icon: 'limit' as const,
            text: `Goes past your limits: ${failures.map((failure) => failureText(failure, u)).join(', ')}.`,
          },
        ]
      : []),
    ...(best.drawbacks ?? [])
      .flatMap((text) => {
        const icon = DRAWBACKS.find(([about]) => about.test(text))?.[1];
        return icon ? [{ icon, text }] : [];
      })
      .slice(0, 2),
    ...(water ? [{ icon: 'water' as const, text: `${water}.` }] : []),
  ];
};

const windSentence = (c: Conditions, limit: number | undefined, u: Show) => {
  const parts = Object.entries(c.windDistanceFractions ?? {}).toSorted(
    (a, b) => b[1] - a[1],
  );
  const [first] = parts;
  const gusts = c.maximumGustKph;
  return [
    first
      ? `${sentenceCase(first[0])} for ${percent(first[1])}% of the distance.`
      : null,
    gusts === undefined
      ? null
      : `Gusts peak at ${speed(gusts, u)}${
          limit === undefined
            ? ''
            : `, ${gusts > limit ? 'over' : 'within'} your ${speed(limit, u)} limit`
        }.`,
  ]
    .filter(Boolean)
    .join(' ');
};

const rainSentence = (c: Conditions) => {
  const summary = c.precipitationSummary ?? 'dry';
  const first =
    summary === 'dry'
      ? 'Dry throughout.'
      : summary === 'possible'
        ? 'Rain is possible.'
        : `${sentenceCase(summary.replaceAll('_', ' '))} forecast.`;
  return `${first} The highest hourly chance of rain is ${percent(c.maximumPrecipitationProbability)}%.`;
};

const factorsOf = (
  best: Best,
  ranking: Ranking,
  prefs: Preferences | undefined,
  u: Show,
): Scored['factors'] => {
  const c = best.conditions;
  const ideal = best.temperatureAssessment?.idealRangeC;
  const sunny = c.skyConditionDistanceFractions;
  const cloud = c.cloudCoverFraction;
  const text: Record<Factor, [name: string, text: string | null]> = {
    dryness: ['Rain', rainSentence(c)],
    wind: ['Wind', windSentence(c, prefs?.minimumStandards.maximumGustKph, u)],
    temperature: [
      'Temperature',
      `${temps(c, u)} along the way.${ideal ? ` Your ideal range is ${degrees(ideal.minimum, u)}–${degrees(ideal.maximum, u)}°.` : ''}`,
    ],
    clearSkies: [
      'Sky',
      cloud
        ? `${[sky(c)?.text, `about ${percent(cloud.mean)}% cloud cover`].filter(Boolean).join(', ')}.`
        : null,
    ],
    sunshine: [
      'Sunshine',
      sunny
        ? `Sunny or sunny spells for ${percent((sunny.sunny ?? 0) + (sunny.sunnyIntervals ?? 0))}% of the distance.`
        : null,
    ],
    climbing: [
      'Climbing',
      ranking.ascentM === null
        ? null
        : `${height(ranking.ascentM, u)} of climbing over ${distance(ranking.distanceM, u)}.`,
    ],
    distance: ['Distance', `${distance(ranking.distanceM, u)}.`],
  };
  return (Object.entries(text) as [Factor, [string, string | null]][])
    .flatMap(([factor, [name, sentence]]) => {
      const score = best.factors?.[factor];
      return score == null
        ? []
        : [{ name, score: Math.round(score), text: sentence ?? '' }];
    })
    .toSorted((a, b) => b.score - a.score);
};

const skyOf = (c: Conditions): Scored['sky'] => {
  const shares = c.skyConditionShares;
  if (!shares) return null;
  const { sunny = 0, sunnyIntervals = 0, unknown = 0 } = shares;
  const all = Object.values(shares).reduce<number>((n, x) => n + (x ?? 0), 0);
  const parts = (
    [
      ['sunny', sunny],
      ['sunnyIntervals', sunnyIntervals],
      ['other', all - sunny - sunnyIntervals - unknown],
      ['unknown', unknown],
    ] as const
  )
    .filter(([, share]) => share > 0.001)
    .map(([kind, share]) => ({
      kind,
      name: SKY_NAMES[kind],
      share,
      text: approx(share),
    }));
  return { headline: sky(c), shares: parts };
};

const hoursOf = (best: Best, timeZone: string, u: Show): Hour[] =>
  (best.rideHours ?? []).map(({ start, conditions: c }, i) => {
    const w = c?.averageWindSpeedKph;
    const from = c?.windFromDegrees;
    return {
      time: clock(i ? start : best.departureAt, timeZone),
      sky: c && sky(c),
      temperature: c?.temperatureC
        ? `${degrees((c.temperatureC.minimum + c.temperatureC.maximum) / 2, u)}°`
        : '–',
      wind:
        w == null
          ? '–'
          : `${from == null ? '' : `${compass(from)} `}${speedIn(w, u)}`,
      gusts:
        c?.maximumGustKph === undefined
          ? '–'
          : String(speedIn(c.maximumGustKph, u)),
      rain: c ? `${percent(c.maximumPrecipitationProbability)}%` : '–',
    };
  });

const windOf = (
  best: Best & Departure,
  prefs: Preferences | undefined,
  u: Show,
) => {
  const from = best.conditions.windFromDegrees ?? null;
  const kph = best.conditions.averageWindSpeedKph;
  return {
    ...windPanel(best, null, u, prefs),
    from,
    speed: speedIn(kph, u),
    unit: u.wind,
    title:
      kph < NAMED_WIND_KPH
        ? 'Light wind'
        : from === null
          ? 'Variable wind'
          : `Wind from the ${heading(from)}`,
  };
};

const since = (
  { by, changedAt }: NonNullable<Best['scoreChange']>,
  { timeZone, generatedAt }: Recommendations,
) => {
  const change = `${by > 0 ? '▲' : '▼'} ${Math.abs(by)}`;
  if (!changedAt) return change;
  const date = localDate(changedAt, timeZone);
  return `${change} since ${
    date === localDate(generatedAt, timeZone)
      ? clock(changedAt, timeZone)
      : shortDate(date)
  }`;
};

const scoredOf = (
  { route, recs, departure, lastRidden, origin, units }: DetailInput,
  ranking: Ranking,
  chosen: Best,
): Scored | null => {
  if (!recs || !ranking.best) return null;
  const { timeZone } = recs;
  const prefs = recs.resolvedPreferences;
  const starts = [ranking.best, ...(ranking.alternatives ?? [])];
  const rain = complete(chosen) ? rainPanel(chosen, timeZone) : null;
  const rc = chosen.roadConditions;
  const roads = roadsPanel(rc, ranking.distanceM);
  const water =
    roads?.water && rc?.scoringApplied && !rain?.wet ? roads.headline : null;
  const today = localDate(recs.generatedAt, timeZone);
  const ridden = lastRidden && `last ridden ${dayMonth(lastRidden, today)}`;
  const start = clock(chosen.departureAt, timeZone);
  const finish = clock(chosen.finishAt, timeZone);
  const score = Math.round(chosen.score);
  const ride: CalendarRide = {
    routeId: route.id,
    name: route.name,
    departureAt: chosen.departureAt,
    finishAt: chosen.finishAt,
    notes: `Score ${score}, ${scoreWord(chosen.score)}\n${distance(ranking.distanceM, units)}${climb(ranking.ascentM, units)}`,
    url: `${origin}/routes/${route.id}?day=${chosen.date}`,
  };
  return {
    score,
    gold: isGold(chosen.score),
    word: scoreWord(chosen.score),
    windUnit: units.wind,
    verdict: verdictLine(
      {
        ...ranking,
        best: chosen,
        verdict:
          chosen === ranking.best
            ? ranking.verdict
            : {
                status:
                  chosen.standards.status === 'below'
                    ? 'below_minimums'
                    : 'meets',
                reason: '',
              },
      },
      units,
    ),
    sub: sentenceCase(
      [chosen.scoreChange && since(chosen.scoreChange, recs), ridden]
        .filter(Boolean)
        .join(' · '),
    ),
    notes: notesOf(chosen, water, units),
    departures: starts.map((b, i) => ({
      time: clock(b.departureAt, timeZone),
      score: Math.round(b.score),
      gold: isGold(b.score),
      selected: i === departure,
    })),
    start,
    finish,
    hours: hoursOf(chosen, timeZone, units),
    temperature:
      complete(chosen) && prefs
        ? temperaturePanel(chosen, timeZone, units, prefs)
        : null,
    rain,
    roads: roads && { ...roads, attribution: rc?.source?.attribution ?? null },
    sky: skyOf(chosen.conditions),
    wind: complete(chosen) ? windOf(chosen, prefs, units) : null,
    stretches: chosen.windStretches ?? [],
    factors: factorsOf(chosen, ranking, prefs, units),
    why: `Each factor is weighted by your preferences.${
      rc && roads && rc.scoringApplied && roadHeadline(rc).water && !rain?.wet
        ? ' Surface water also lowers this score.'
        : ''
    }`,
    calendar: {
      when: `${weekday(chosen.date)} ${start}–${finish}`,
      ride,
      google: googleUrl(ride),
    },
  };
};

const stateOf = (
  { listed, recs, recsFailed, paused, when }: DetailInput,
  ranking: Ranking | undefined,
): NonNullable<Detail['state']> => {
  if (paused)
    return {
      icon: 'paused',
      title: 'Ride On is paused',
      text: 'Resume to see forecasts and scores again.',
    };
  if (!listed)
    return {
      icon: 'route',
      title: 'Not on your shortlist',
      text: 'Add it to your shortlist to score it for the next 7 days.',
    };
  if (recsFailed && !ranking)
    return {
      icon: 'failed',
      title: "Couldn't check the forecast",
      text: 'Check your connection and try again.',
    };
  if (!ranking && when && isTooFar(recs, when.day))
    return { icon: 'gap', title: 'Forecast incomplete', text: `${TOO_FAR}.` };
  if (!recs || !ranking)
    return {
      icon: 'waiting',
      title: 'Checking the forecast…',
      text: 'The score arrives in a moment.',
    };
  if (ranking.verdict.code === 'missing_elevation')
    return {
      icon: 'elevation',
      title: 'Elevation unavailable',
      text: 'We need elevation data to assess your climbing preference. With No Preference, this route is scored on its weather.',
    };
  if (ranking.verdict.status === 'doesnt_fit')
    return {
      icon: 'window',
      title: "Doesn't fit your window",
      text: ranking.verdict.reason,
      tryDaylight: !!when && (when.window ?? when.usual) !== 'daylight',
    };
  return {
    icon: 'gap',
    title: 'Forecast incomplete',
    text: ranking.verdict.reason,
  };
};

export const detail = (input: DetailInput): Detail => {
  const { route, listed, recs, departure, units, paused, when } = input;
  const ranking = listed ? rankingOf(recs, route.id) : undefined;
  const chosen = listed ? rideOf(recs, route.id, departure) : undefined;
  const scored = ranking && chosen ? scoredOf(input, ranking, chosen) : null;
  const unpaved = route.surfaceSummary?.unpavedFraction;
  const best =
    input.pick?.kind === 'best_pick' &&
    ranking?.verdict.status !== 'below_minimums';
  const plan = (listed && !paused && when?.plan) || null;
  const picked = !plan && input.pick?.routeId === route.id && scored;
  const planned = when && isPlanned(plan, when);
  return {
    id: route.id,
    name: route.name,
    pick: planned
      ? 'Planned'
      : picked
        ? best
          ? 'Best pick'
          : 'Best available'
        : null,
    dep:
      recs && scored && chosen
        ? `${shortDate(chosen.date)}, ${span(chosen, recs)}`
        : '',
    facts: `↔ ${distance(route.distanceM, units)}${climb(route.ascentM, units)}${
      unpaved == null ? '' : ` · ${percent(unpaved)}% unpaved`
    }`,
    metres: route.distanceM,
    listed,
    state: scored ? null : stateOf(input, ranking),
    scored,
    when:
      when &&
      recs &&
      listed &&
      !paused &&
      (ranking
        ? ranking.verdict.code !== 'missing_elevation'
        : isTooFar(recs, when.day))
        ? whenOf(when, ranking?.effectiveWindow, recs.timeZone)
        : null,
    plan: when && !paused ? planRow(plan, when, !!scored) : null,
    cycleTravel:
      route.source?.providerId === 'cycle-travel'
        ? `https://cycle.travel/map/journey/${route.source.externalId}`
        : null,
    gpx: route.geometryStatus === 'available',
  };
};
