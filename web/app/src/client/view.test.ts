import { expect, test } from 'bun:test';
import type { NextWindows } from '@ride-on/core/types';
import type { LibraryRoute } from './library.ts';
import type { Planned } from './plans.ts';
import { KM } from './units.ts';
import {
  askText,
  type Best,
  banner,
  bestDay,
  chips,
  type DaySummary,
  dayName,
  dayParam,
  dayToShow,
  deleteText,
  editRows,
  failedText,
  isDue,
  libraryFacts,
  panel,
  pausedRoutes,
  type Ranking,
  type Recommendations,
  rankingOf,
  retrievedText,
  rideOf,
  shownDay,
  source,
  strip,
} from './view.ts';

// Trimmed from a local `POST /recommendations` answer (30 October 2026, Met Office data).
const route = (
  id: string,
  name: string,
  distanceM: number,
  extra: Partial<LibraryRoute> = {},
): LibraryRoute => ({
  id,
  name,
  version: 1,
  distanceM,
  ascentM: 120,
  geometryStatus: 'available',
  createdAt: '2026-10-30T20:00:00Z',
  source: null,
  surfaceSummary: null,
  ...extra,
});
const best = (
  departureAt: string,
  finishAt: string,
  score: number,
  extra: Partial<Best> = {},
): Best => ({
  date: departureAt.slice(0, 10),
  departureAt,
  finishAt,
  score,
  standards: { status: 'not_configured', failures: [] },
  scoreChange: null,
  conditions: {
    temperatureC: { minimum: 15.3, maximum: 15.4 },
    averageWindSpeedKph: 5.06,
    maximumPrecipitationProbability: 0.04,
    precipitationSummary: 'dry',
    skyConditionDistanceFractions: null,
  },
  ...extra,
});
const ranking = (
  { id, name, distanceM }: LibraryRoute,
  b: Best | null,
  verdict: Ranking['verdict'] = { status: 'meets', reason: '' },
): Ranking => ({
  routeId: id,
  routeName: name,
  distanceM,
  ascentM: 120,
  best: b,
  verdict,
});

const richmond = route('rp', 'Richmond Park', 15_700);
const kingston = route('kl', 'Kingston Loop', 22_970, {
  source: { providerId: 'cycle-travel', externalId: '1' },
  surfaceSummary: { unpavedFraction: 0.12 },
});
const windsor = route('wr', 'Windsor Run', 39_840);
const boxHill = route('bh', 'Box Hill', 31_460);
const routes = [richmond, kingston, windsor, boxHill];
const recs: Recommendations = {
  generatedAt: '2026-10-30T20:36:30.455Z',
  timeZone: 'Europe/London',
  days: [],
  recommendation: { routeId: 'rp', kind: 'best_pick' },
  rankings: [
    ranking(
      richmond,
      best('2026-10-31T14:00:00.000Z', '2026-10-31T14:47:05.968Z', 97.47),
    ),
    ranking(
      kingston,
      best('2026-10-31T13:30:00.000Z', '2026-10-31T14:38:53.747Z', 96.18, {
        scoreChange: { by: 3 },
      }),
    ),
  ],
  unranked: [],
  weather: {
    retrieval: { latestAt: '2026-10-30T20:36:32.921Z' },
    attribution: [
      {
        text: 'Powered by Met Office data',
        url: 'https://www.metoffice.gov.uk/',
      },
    ],
  },
};
const input = {
  routes,
  shortlist: ['rp', 'kl'],
  recs,
  checking: new Set<string>(),
  recsFailed: false,
  asking: false,
  saved: false,
  next: null,
  now: new Date(recs.generatedAt),
  query: '',
  units: KM,
};

test('the pill takes its words from the kind of recommendation', () => {
  const kind = (kind: 'best_pick' | 'best_available') =>
    panel({
      ...input,
      recs: { ...recs, recommendation: { routeId: 'rp', kind } },
    }).best?.pick;
  expect(kind('best_pick')).toBe('Best pick');
  expect(kind('best_available')).toBe('Best available');
});

test('days read Today, Tomorrow, then the weekday', () => {
  expect(dayName('2026-10-30', '2026-10-30')).toBe('Today');
  expect(dayName('2026-10-31', '2026-10-30')).toBe('Tomorrow');
  expect(dayName('2026-11-01', '2026-10-30')).toBe('Sunday');
});

test('the best pick card', () => {
  expect(panel(input).best).toEqual({
    id: 'rp',
    pick: 'Best pick',
    day: 'Tomorrow',
    name: 'Richmond Park',
    dep: '14:00 → ~14:47',
    facts: '↔ 15.7 km · 120 m climb',
    score: 97,
    gold: true,
    word: 'Great',
    chips: [
      { icon: 'thermometer', text: '15°' },
      { icon: 'wind', text: '5 km/h' },
      { icon: 'dropletOff', text: 'Dry' },
    ],
    verdict: { text: 'Meets your preferences', tone: 'meets' },
  });
});

test('chips show the sky for most of the ride, and the rain in words', () => {
  expect(
    chips(
      {
        temperatureC: { minimum: 13.2, maximum: 15.4 },
        averageWindSpeedKph: null,
        maximumPrecipitationProbability: 0.4,
        precipitationSummary: 'light_showers',
        skyConditionDistanceFractions: { sunnyIntervals: 0.7, cloudy: 0.3 },
      },
      KM,
    ),
  ).toEqual([
    { icon: 'thermometer', text: '13–15°' },
    { icon: 'cloudSun', text: 'Sunny intervals' },
    { icon: 'cloudRain', text: 'Light showers' },
  ]);
  const { conditions } = best('', '', 0);
  const rain = (precipitationSummary: string, chance: number) =>
    chips(
      {
        ...conditions,
        precipitationSummary,
        maximumPrecipitationProbability: chance,
      },
      KM,
    ).at(-1);
  expect(rain('possible', 0.3)).toEqual({
    icon: 'cloudRain',
    text: '30% chance of rain',
  });
  expect(rain('dry', 0.04)).toEqual({ icon: 'dropletOff', text: 'Dry' });
});

test('shortlist rows: the score, its change, the window and the conditions', () => {
  const view = panel(input);
  expect(view.rows).toEqual([
    {
      id: 'kl',
      name: 'Kingston Loop',
      score: '96',
      gold: true,
      delta: '▲ 3',
      l1: 'Great · 13:30 → ~14:38',
      l2: '23.0 km · 15° · 5 km/h · dry',
      below: '',
    },
  ]);
  expect(view.count).toBe('2 of 12');
  expect(view.footer).toEqual({
    updated: 'Updated 20:36',
    attribution: [],
  });
});

test('below your minimums: the warning line says which, and the verdict turns grey', () => {
  const below = ranking(
    windsor,
    best('2026-10-31T10:00:00.000Z', '2026-10-31T12:00:00.000Z', 40, {
      standards: {
        status: 'below',
        failures: [
          { standard: 'maximumGustKph', limit: 30, actual: 38.2 },
          { standard: 'minimumTemperatureC', limit: 4, actual: 2.1 },
        ],
      },
    }),
    { status: 'below_minimums', reason: '' },
  );
  const view = panel({
    ...input,
    shortlist: ['wr'],
    recs: { ...recs, recommendation: null, rankings: [below] },
  });
  expect(view.best?.pick).toBe('Best available');
  expect(view.best?.verdict).toEqual({
    text: 'Below your minimums: gusts 38 km/h, low of 2°',
    tone: 'low',
  });
  const other = panel({
    ...input,
    shortlist: ['rp', 'wr'],
    recs: { ...recs, rankings: [recs.rankings[0] as Ranking, below] },
  });
  expect(other.rows[0]?.below).toBe(
    'Below your minimums: gusts 38 km/h, low of 2°',
  );
});

test("routes that don't fit get their own section; incomplete ones stay in the shortlist", () => {
  const view = panel({
    ...input,
    shortlist: ['rp', 'wr', 'bh'],
    recs: {
      ...recs,
      rankings: [recs.rankings[0] as Ranking],
      unranked: [
        ranking(windsor, null, {
          status: 'doesnt_fit',
          reason: 'Takes 2 h 10 min; your window is 1 h 30 min.',
        }),
        ranking(boxHill, null, {
          status: 'incomplete',
          reason: 'No forecast for this area yet.',
        }),
      ],
    },
  });
  expect(view.doesntFit).toEqual([
    {
      id: 'wr',
      name: 'Windsor Run',
      facts: '39.8 km · 120 m climb',
      reason: 'Takes 2 h 10 min; your window is 1 h 30 min.',
    },
  ]);
  expect(view.rows.map(({ id, score, l1 }) => ({ id, score, l1 }))).toEqual([
    { id: 'bh', score: '–', l1: 'No forecast for this area yet.' },
  ]);
});

test('a just-added route reads "Checking the forecast…" until the answer comes', () => {
  const adding = { ...input, shortlist: ['rp', 'kl', 'wr'] };
  const checking = panel({ ...adding, checking: new Set(['wr']) });
  expect(checking.rows.at(-1)).toMatchObject({
    id: 'wr',
    score: '–',
    l1: 'Checking the forecast…',
    l2: '39.8 km',
  });
  const failed = panel({
    ...adding,
    checking: new Set(['wr']),
    recsFailed: true,
  });
  expect(failed.rows.at(-1)?.l1).toBe("Couldn't check the forecast");
  // Before the first answer, every shortlisted route is waiting.
  expect(panel({ ...input, recs: null }).rows.map((row) => row.id)).toEqual([
    'rp',
    'kl',
  ]);
});

test('the library lists the routes not shortlisted, with where they came from', () => {
  const view = panel({ ...input, shortlist: ['rp'] });
  expect(view.library.map((row) => row.id)).toEqual(['kl', 'wr', 'bh']);
  expect(view.library[0]).toEqual({
    id: 'kl',
    name: 'Kingston Loop',
    facts: '23.0 km · 120 m · 12% unpaved',
    src: 'cycle.travel',
  });
  expect(view.libraryCount).toBe('3 routes');
  expect(libraryFacts(richmond, KM)).toBe('15.7 km · 120 m');
  expect(source(richmond)).toBe('GPX upload');
});

test('search filters every section by name, the best pick included', () => {
  const view = panel({ ...input, shortlist: ['rp', 'kl'], query: ' king ' });
  expect(view.best).toBeNull();
  expect(view.rows.map((row) => row.id)).toEqual(['kl']);
  expect(view.library).toEqual([]);
  // The counts stay the shortlist's, not the search's.
  expect(view.count).toBe('2 of 12');
});

const day = (
  date: string,
  quality: number | null,
  extra: Partial<DaySummary> = {},
): DaySummary => ({
  date,
  availability: 'full',
  availabilityReason: 'available',
  quality,
  best:
    quality === null
      ? null
      : { standards: { status: 'not_configured', failures: [] } },
  selected: false,
  ...extra,
});
const none = (date: string, availabilityReason: string) =>
  day(date, null, { availability: 'none', availabilityReason });
const wet = (standard: string): Partial<DaySummary> => ({
  best: {
    standards: {
      status: 'below',
      failures: [{ standard, limit: 0.4, actual: 0.9 }],
    },
  },
});
const week = [
  none('2026-12-24', 'no_remaining_window'),
  day('2026-12-25', 77.79),
  day('2026-12-26', 20, wet('maximumPrecipitationProbability')),
  day('2026-12-27', 95.16, { selected: true }),
  day('2026-12-28', 95.16),
  day('2026-12-29', null, { availability: 'partial' }),
  none('2026-12-30', 'outside_forecast_horizon'),
];

test('the best day has the highest score, and the earliest wins a tie', () => {
  expect(bestDay(week)).toBe('2026-12-27');
  // Nothing scored: the first day with a ride, or else today.
  expect(bestDay(week.filter((d) => d.quality === null))).toBe('2026-12-29');
  expect(bestDay([none('2026-12-24', 'missing_data')])).toBe('2026-12-24');
  expect(bestDay([])).toBeUndefined();
});

test('a linked day is kept while it can be chosen, or else the best day shows', () => {
  expect(dayToShow(week, '2026-12-25')).toBe('2026-12-25');
  expect(dayToShow(week, '2026-12-26')).toBe('2026-12-26');
  expect(dayToShow(week, '2026-12-24')).toBe('2026-12-27');
  expect(dayToShow(week, '2026-10-01')).toBe('2026-12-27');
  expect(dayToShow(week, null)).toBe('2026-12-27');
  expect(shownDay({ ...recs, days: week })).toBe('2026-12-27');
});

test('?day= takes real dates only', () => {
  expect(dayParam('?day=2026-10-27')).toBe('2026-10-27');
  expect(
    ['', '?day=', '?day=2026-02-30', '?day=27-10-2026', '?day=2026'].map(
      dayParam,
    ),
  ).toEqual([null, null, null, null, null]);
});

test('the strip: scores, a rain-out, and why a day can’t be chosen', () => {
  const { tiles, summary } = strip(week, '2026-12-27', '2026-12-24');
  expect(
    tiles.map(({ name, text, kind, height }) => [name, text, kind, height]),
  ).toEqual([
    ['Thu', 'Passed', 'off', 3],
    ['Fri', '78', 'score', 20],
    ['Sat', '', 'rain', 3],
    ['Sun', '95', 'score', 25],
    ['Mon', '95', 'score', 25],
    ['Tue', '–', 'score', 3],
    ['Wed', 'Not yet', 'off', 3],
  ]);
  expect(tiles.map((t) => t.label)).toEqual([
    'Thursday, Your window has passed',
    'Friday, 78, Great',
    'Saturday, rain past your limit',
    'Sunday, 95, Great',
    'Monday, 95, Great',
    'Tuesday, no score',
    'Wednesday, Forecast not available yet',
  ]);
  expect(tiles.filter((t) => t.selected).map((t) => t.name)).toEqual(['Sun']);
  expect(tiles.filter((t) => t.gold).map((t) => t.name)).toEqual([
    'Sun',
    'Mon',
  ]);
  expect(summary).toBe('Best day: Sunday, 95. Showing Sunday.');
});

test('a ride past another limit keeps its score, and an unknown reason reads "No data"', () => {
  const { tiles } = strip(
    [
      day('2026-12-24', 41, wet('maximumGustKph')),
      none('2026-12-25', 'missing_data'),
    ],
    null,
    '2026-12-24',
  );
  expect(tiles.slice(0, 2).map((t) => [t.kind, t.text])).toEqual([
    ['score', '41'],
    ['off', 'No data'],
  ]);
});

test('the strip holds seven blank days until the forecast is in', () => {
  const { tiles, summary } = strip([], null, '2026-12-29');
  expect(tiles.map((t) => t.name).join(' ')).toBe(
    'Tue Wed Thu Fri Sat Sun Mon',
  );
  expect(tiles.every((t) => t.kind === 'off' && !t.text && !t.selected)).toBe(
    true,
  );
  expect(summary).toBe('');
});

test('a route with no elevation leaves out its climb, and says so when climbing decides', () => {
  const flat = { ...boxHill, ascentM: null };
  const unranked = ranking(flat, null, {
    status: 'incomplete',
    code: 'missing_elevation',
    reason: 'No elevation.',
  });
  const view = panel({
    ...input,
    routes: [richmond, kingston, windsor, flat],
    shortlist: ['rp', 'kl', 'bh'],
    recs: { ...recs, unranked: [{ ...unranked, ascentM: null }] },
  });
  expect(libraryFacts(flat, KM)).toBe('31.5 km');
  expect(view.rows.find((r) => r.id === 'bh')).toMatchObject({
    l1: 'Elevation unavailable',
    l2: '31.5 km',
  });
});

test('a ride is the best start or one of its alternatives, and a missing one falls back to the best', () => {
  const later = best('2026-10-31T14:30:00.000Z', '2026-10-31T15:17:05Z', 90);
  const [first, second] = recs.rankings;
  if (!first || !second) throw new Error('no rankings');
  const some = {
    ...recs,
    rankings: [{ ...first, alternatives: [later] }],
    unranked: [ranking(boxHill, null)],
  };
  expect(rideOf(some, 'rp', 0)).toBe(first.best ?? undefined);
  expect(rideOf(some, 'rp', 1)).toBe(later);
  expect(rideOf(some, 'rp', 3)).toBe(first.best ?? undefined);
  expect(rideOf(some, 'bh', 0)).toBeUndefined();
  expect(rankingOf(some, 'bh')?.routeId).toBe('bh');
  expect(rankingOf(null, 'rp')).toBeUndefined();
});

test('while paused the routes stay to browse, with nothing scored', () => {
  const sections = pausedRoutes(routes, [windsor.id, boxHill.id], '', KM);
  expect(sections.map(({ title, count }) => [title, count])).toEqual([
    ['Shortlist', '2 routes'],
    ['Library', '2 routes'],
  ]);
  expect(sections[0]?.rows.map(({ id }) => id)).toEqual([
    boxHill.id,
    windsor.id,
  ]);
  const [only, ...rest] = pausedRoutes(routes, [windsor.id], 'WIND', KM);
  expect(rest).toEqual([]);
  expect(only).toMatchObject({ title: 'Shortlist', count: '1 route' });
  expect(pausedRoutes(routes, [], 'nowhere', KM)).toEqual([]);
  const everyId = routes.map(({ id }) => id);
  expect(pausedRoutes(routes, everyId, '', KM)[1]).toMatchObject({
    title: 'Library',
    count: '0 routes',
  });
});

test('Edit Library lists every route from A to Z, with where it is', () => {
  const from = (providerId: string) => ({
    source: { providerId, externalId: '1' } as LibraryRoute['source'],
  });
  const all = [
    route('w', 'Windsor', 40_000, from('cycle-travel')),
    route('b', 'Box Hill', 62_000),
    route('a', 'ashdown', 80_000, { ascentM: null }),
  ];
  const { count, rows } = editRows(all, ['b'], '', KM);
  expect(count).toBe('3 routes');
  expect(rows).toEqual([
    { id: 'a', name: 'ashdown', facts: '80.0 km', where: 'GPX upload' },
    {
      id: 'b',
      name: 'Box Hill',
      facts: '62.0 km · 120 m climb',
      where: 'On your shortlist',
    },
    {
      id: 'w',
      name: 'Windsor',
      facts: '40.0 km · 120 m climb',
      where: 'cycle.travel',
    },
  ]);
  const searched = editRows(all, [], ' WIND', KM);
  expect(searched.rows.map(({ id }) => id)).toEqual(['w']);
  expect(searched.count).toBe('3 routes');
});

test('Edit Library and the question before deleting know which rides are planned', () => {
  const mine = [route('b', 'Box Hill', 62_000), route('w', 'Windsor', 40_000)];
  const plan = { routeId: 'b', date: '2026-10-25', window: null };
  expect(
    editRows(mine, ['b', 'w'], '', KM, [plan]).rows.map(({ where }) => where),
  ).toEqual(['Planned for Sun 25 Oct', 'On your shortlist']);
  expect(askText(mine.slice(0, 1), [plan]).text).toEndWith(
    "and you can't undo it. Its plan for Sun 25 Oct goes too.",
  );
  expect(askText(mine, [plan]).text).toEndWith('Any plans for them go too.');
  expect(askText(mine.slice(1), [plan]).text).not.toContain('plan');
});

test('the question names what goes, and what stays on cycle.travel', () => {
  const mine = route('b', 'Box Hill', 62_000);
  const theirs = route('w', 'Windsor', 40_000, {
    source: {
      providerId: 'cycle-travel',
      externalId: '1',
    } as LibraryRoute['source'],
  });
  expect(askText([mine])).toEqual({
    title: 'Delete Box Hill?',
    text: "This removes it from Ride On on all your devices, and you can't undo it.",
  });
  expect(askText([theirs]).text).toEndWith(
    'It stays on cycle.travel, so you can add it again.',
  );
  expect(askText([mine, theirs])).toEqual({
    title: 'Delete 2 routes?',
    text: "This removes them from Ride On on all your devices, and you can't undo it. Routes from cycle.travel stay there, so you can add them again.",
  });
  expect([0, 1, 2].map(deleteText)).toEqual([
    'Choose routes to delete',
    'Delete 1 Route',
    'Delete 2 Routes',
  ]);
});

const reasoned = (
  date: string,
  availabilityReason: string,
  selected = true,
): DaySummary => ({
  date,
  availability: 'full',
  availabilityReason,
  quality: null,
  best: null,
  selected,
});
const [first, second] = recs.rankings as [Ranking, Ranking];
const far = { status: 'above_range' } as const;

test('one banner at most: the provider, then the limits, then the distance', () => {
  const said = (some: Partial<Recommendations>) =>
    banner({ ...recs, ...some }, input.shortlist)?.text;
  const outOfRange = [first, second].map((r) => ({ ...r, distanceFit: far }));
  const wrong: Partial<Recommendations> = {
    days: [reasoned('2026-10-31', 'provider_unavailable')],
    rankings: outOfRange,
    minimumStandardsStatus: 'none_meet',
  };
  expect(said(wrong)).toBe('Your provider has no forecast for these days.');
  expect(said({ ...wrong, days: [] })).toStartWith('Each of these rides goes');
  expect(
    said({ rankings: outOfRange, minimumStandardsStatus: 'unknown' }),
  ).toStartWith("We couldn't confirm a ride");
  expect(said({ rankings: outOfRange })).toStartWith('None of your selected');
  expect(
    said({
      rankings: [{ ...first, distanceFit: far }, second],
      minimumStandardsStatus: 'match_found',
    }),
  ).toBeUndefined();
  expect(said({})).toBeUndefined();
  expect(banner(null, input.shortlist)).toBeNull();
});

test('the banner is about the shortlist and the day on show', () => {
  const library = { ...ranking(windsor, first.best), distanceFit: far };
  expect(banner({ ...recs, rankings: [library] }, input.shortlist)).toBeNull();
  const days = [
    reasoned('2026-10-31', 'available'),
    reasoned('2026-11-01', 'provider_unavailable', false),
  ];
  expect(banner({ ...recs, days }, input.shortlist)).toBeNull();
  expect(
    banner(
      {
        ...recs,
        days: [reasoned('2026-10-31', 'provider_unavailable')],
        weather: {
          retrieval: null,
          attribution: [],
          selectedProvider: { id: 'met', name: 'Met Office' },
        },
      },
      input.shortlist,
    ),
  ).toMatchObject({
    text: 'Met Office has no forecast for these days.',
    action: 'Change forecast provider',
  });
});

const tooLong: Ranking['verdict'] = {
  status: 'doesnt_fit',
  reason: 'Needs 1 h more than you have',
};
const noRide: Recommendations = {
  ...recs,
  minimumStandardsStatus: 'none_meet',
  recommendation: null,
  rankings: [],
  unranked: [
    { ...ranking(richmond, null, tooLong), estimatedDurationMinutes: 47 },
    { ...ranking(kingston, null, tooLong), estimatedDurationMinutes: 183 },
  ],
  riding: { window: { start: '10:00', end: '10:30' } },
};
const next = {
  timeZone: 'Europe/London',
  recommendedKind: 'best_next_days',
  windows: [
    {
      kind: 'tomorrow',
      date: '2026-10-31',
      window: { start: '08:00', end: '11:00' },
      effectiveWindow: null,
      best: {
        ...best('2026-10-31T08:30:00.000Z', '2026-10-31T09:17:00.000Z', 71.6),
        routeId: 'rp',
        routeName: 'Richmond Park',
      },
    },
    {
      kind: 'best_next_days',
      date: '2026-11-02',
      window: 'daylight',
      effectiveWindow: null,
      best: {
        ...best('2026-11-02T12:00:00.000Z', '2026-11-02T13:09:00.000Z', 88),
        routeId: 'kl',
        routeName: 'Kingston Loop',
      },
    },
  ],
} as unknown as NextWindows;

test('nothing fits the window: the times that would work, and what each route needs', () => {
  const shown = panel({ ...input, recs: noRide, next });
  expect(shown.banner).toBeNull();
  expect(shown.best).toBeNull();
  expect(shown.doesntFit).toEqual([]);
  expect(shown.noFit?.text).toBe(
    'Nothing on your shortlist fits 10:00–10:30 in daylight in the next 7 days. These would work:',
  );
  expect(
    shown.noFit?.windows.map(({ name, score, first }) => [name, score, first]),
  ).toEqual([
    ['Tomorrow morning', 72, false],
    ['Best in the next 6 days', 88, true],
  ]);
  expect(shown.noFit?.windows[0]).toMatchObject({
    when: 'Sat 31 Oct · 08:00–11:00',
    ride: 'Richmond Park, leave 08:30 · 15° dry',
  });
  expect(shown.rows.map(({ l1 }) => l1)).toEqual([
    'Needs about 45 min',
    'Needs about 3 h 5 min',
  ]);
});

test('no other times: it says so without offering any', () => {
  expect(panel({ ...input, recs: noRide }).noFit).toEqual({
    text: 'Nothing on your shortlist fits 10:00–10:30 in daylight in the next 7 days.',
    windows: [],
  });
});

test('one route that fits is enough to list the rest under Doesn’t fit', () => {
  const some = {
    ...noRide,
    rankings: [first],
    unranked: noRide.unranked.slice(1),
  };
  const shown = panel({ ...input, recs: some });
  expect(shown.noFit).toBeNull();
  expect(shown.best?.id).toBe('rp');
  expect(shown.doesntFit).toMatchObject([
    { id: 'kl', reason: 'Needs 1 h more than you have' },
  ]);
});

test('a first load lists the shortlist in the rider’s order while the forecast is on its way', () => {
  const waiting = { ...input, shortlist: ['kl', 'rp'], recs: null };
  const loading = panel({ ...waiting, asking: true });
  expect(loading.best).toBeNull();
  expect(loading.footer).toBeNull();
  expect(loading.rows.map(({ id, l1, waiting }) => [id, l1, waiting])).toEqual([
    ['kl', 'Checking the forecast…', true],
    ['rp', 'Checking the forecast…', true],
  ]);
  const failed = panel({ ...waiting, recsFailed: true });
  expect(failed.failed).toBe('Forecast unavailable.');
  expect(failed.rows[0]?.l1).toBe("Couldn't check the forecast");
  expect(failed.rows[0]?.waiting).toBeUndefined();
});

test('a failed refresh says when the scores are from, and which day once it isn’t today', () => {
  const at = (now: string) => failedText(recs, new Date(now));
  expect(at('2026-10-30T22:00:00Z')).toBe(
    'Forecast unavailable. Showing results from 20:36.',
  );
  expect(at('2026-10-31T09:00:00Z')).toBe(
    'Forecast unavailable. Showing results from Fri 20:36.',
  );
});

test('the footer leaves out the Met Office’s credit and keeps the rest', () => {
  const credit = (text: string, url: string) => ({ text, url });
  const apple = {
    ...credit(
      'Apple Weather',
      'https://developer.apple.com/weatherkit/data-source-attribution/',
    ),
    logo: { lightUrl: 'light.png', darkUrl: 'dark.png' },
  };
  const cwa = credit('CWA open data', 'https://opendata.cwa.gov.tw/');
  const attribution = [...(recs.weather?.attribution ?? []), apple, cwa];
  const weather = { retrieval: null, attribution };
  expect(
    panel({ ...input, recs: { ...recs, weather } }).footer?.attribution,
  ).toEqual([apple, cwa]);
});

test('Preferences says when the forecast was retrieved, and which day once it isn’t today', () => {
  const at = (now: string) => retrievedText(recs, new Date(now));
  expect(at('2026-10-30T22:00:00Z')).toBe('20:36');
  expect(at('2026-10-31T09:00:00Z')).toBe('Fri 20:36');
  expect(retrievedText(null, new Date())).toBeNull();
  expect(retrievedText({ ...recs, weather: null }, new Date())).toBeNull();
});

test('saved scores say how old they are until they’re refreshed', () => {
  const updated = (now: string, saved = true) =>
    panel({ ...input, saved, now: new Date(now) }).footer?.updated;
  expect(updated('2026-10-30T20:36:50Z')).toBe('Updated just now');
  expect(updated('2026-10-30T21:16:31Z')).toBe('Updated 40 min ago');
  expect(updated('2026-10-30T22:50:00Z')).toBe('Updated 2h ago');
  expect(updated('2026-11-01T21:00:00Z')).toBe('Updated 2d ago');
  expect(updated('2026-10-30T22:50:00Z', false)).toBe('Updated 20:36');
});

test('scores are due once the forecast moves on or the ride has left', () => {
  const refreshAt = '2026-10-30T21:30:00.000Z';
  const weather = { retrieval: null, attribution: [], refreshAt };
  const due = (now: string, some: Partial<Recommendations> = {}) =>
    isDue({ ...recs, weather, ...some }, new Date(now));
  expect(due('2026-10-30T21:29:59Z')).toBeFalse();
  expect(due(refreshAt)).toBeTrue();
  expect(due('2026-10-31T13:59:00Z', { weather: null })).toBeFalse();
  expect(due('2026-10-31T14:00:00Z', { weather: null })).toBeTrue();
  expect(
    due('2027-01-01T00:00:00Z', { weather: null, rankings: [] }),
  ).toBeFalse();
});

test('a gust limit the ride goes past takes the wind chip', () => {
  const icons = chips(
    {
      ...first.best?.conditions,
      averageWindSpeedKph: 20,
    } as Best['conditions'],
    KM,
    [
      { standard: 'maximumGustKph', limit: 45, actual: 61 },
    ] as Best['standards']['failures'],
  );
  expect(icons.map(({ text }) => text)).toEqual([
    '15°',
    'gusts 61 km/h',
    'Dry',
  ]);
});

const plan = (
  routeId: string,
  date: string,
  extra: Partial<Planned> = {},
): Planned => ({
  routeId,
  date,
  window: null,
  recs: null,
  missed: false,
  ...extra,
});
const onDay: Recommendations = {
  ...recs,
  days: [day('2026-10-31', 97, { selected: true })],
};

test('on its day a planned ride leads the list, and the best pick is a row again', () => {
  const list = panel({
    ...input,
    recs: onDay,
    planned: [plan('kl', '2026-10-31', { recs: onDay })],
  });
  expect(list.best).toMatchObject({
    id: 'kl',
    pick: 'Planned',
    day: 'Sat 31 Oct',
  });
  expect(list.planned).toEqual([]);
  expect(list.rows.map(({ id }) => id)).toEqual(['rp']);
  expect(list.count).toBe(panel(input).count);
});

test('planned for another day it has its own section, and the next ride is the pick', () => {
  const list = panel({
    ...input,
    recs: onDay,
    planned: [plan('rp', '2026-11-01', { recs: onDay })],
  });
  expect(list.best).toMatchObject({ id: 'kl', pick: 'Best pick' });
  expect(list.planned.map(({ id, score }) => [id, score])).toEqual([
    ['rp', '97'],
  ]);
  expect(list.planned[0]?.l1).toStartWith('Sun 1 Nov · ');
  expect(list.rows).toEqual([]);
});

test('planned rides go soonest first, and the better of two on a day leads', () => {
  const both = panel({
    ...input,
    recs: onDay,
    planned: [
      plan('kl', '2026-10-31', { recs: onDay }),
      plan('rp', '2026-10-31', { recs: onDay }),
    ],
  });
  expect(both.best?.id).toBe('rp');
  expect(both.planned.map(({ id }) => id)).toEqual(['kl']);
  const later = panel({
    ...input,
    planned: [plan('rp', '2026-11-03'), plan('kl', '2026-11-01')],
  });
  expect(later.planned.map(({ id }) => id)).toEqual(['kl', 'rp']);
});

test('a planned ride without a score says why', () => {
  const far = {
    ...recs,
    rankings: [],
    days: [none('2026-11-05', 'outside_forecast_horizon')],
  };
  const why = (extra: Partial<Planned>) =>
    panel({ ...input, planned: [plan('kl', '2026-11-05', extra)] }).planned[0];
  expect(why({})).toMatchObject({ score: '–', l2: 'Checking the forecast…' });
  expect(why({ missed: true })?.l2).toBe("Couldn't check the forecast");
  expect(why({ recs: far })?.l2).toBe('No forecast for this day yet');
});

test('the strip marks planned days with their routes, and says their names', () => {
  const { tiles } = strip(week, '2026-12-27', '2026-12-24', [
    { routeId: 'kl', date: '2026-12-28', name: 'Kingston Loop' },
  ]);
  expect(tiles[4]?.dots).toEqual(['kl']);
  expect(tiles[4]?.label).toEndWith(', Kingston Loop planned');
  expect(tiles[3]?.dots).toBeUndefined();
});
