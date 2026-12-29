import { expect, test } from 'bun:test';
import type { RoadConditions } from '@ride-on/core/types';
import { type DetailInput, detail } from './detail.ts';
import type { LibraryRoute } from './library.ts';
import { KM } from './units.ts';
import type { Best, Ranking, Recommendations } from './view.ts';
import type { WhenInput } from './when.ts';

const route: LibraryRoute = {
  id: 'kl',
  name: 'Kingston Loop',
  version: 1,
  distanceM: 22_970,
  ascentM: 120,
  geometryStatus: 'available',
  createdAt: '2026-10-30T20:00:00Z',
  source: { providerId: 'cycle-travel', externalId: '1234' },
  surfaceSummary: { unpavedFraction: 0.12 },
};
const ride = (
  time: string,
  score: number,
  extra: Partial<Best> = {},
): Best => ({
  date: '2026-10-31',
  departureAt: `2026-10-31T${time}:00.000Z`,
  finishAt: '2026-10-31T16:00:00.000Z',
  score,
  standards: { status: 'meets', failures: [] },
  scoreChange: null,
  conditions: {
    temperatureC: { minimum: 8, maximum: 12 },
    averageWindSpeedKph: 15,
    windFromDegrees: 250,
    averageHeadwindKph: 5,
    averageTailwindKph: 5,
    averageCrosswindKph: 5,
    maximumGustKph: 32,
    maximumPrecipitationProbability: 0.04,
    precipitationSummary: 'dry',
    skyConditionDistanceFractions: null,
  },
  ...extra,
});
const ranked = (best: Best | null, extra: Partial<Ranking> = {}): Ranking => ({
  routeId: 'kl',
  routeName: 'Kingston Loop',
  distanceM: 22_970,
  ascentM: 120,
  best,
  verdict: { status: 'meets', reason: '' },
  ...extra,
});
const recs = (ranking?: Ranking): Recommendations => ({
  generatedAt: '2026-10-30T20:36:30.455Z',
  timeZone: 'Europe/London',
  days: [],
  recommendation: { routeId: 'kl', kind: 'best_pick' },
  rankings: ranking?.best ? [ranking] : [],
  unranked: ranking && !ranking.best ? [ranking] : [],
  weather: null,
});
const WHEN: WhenInput = {
  week: [],
  day: '2026-10-31',
  window: null,
  usual: { start: '09:00', end: '17:00' },
  today: '2026-10-30',
};
const show = (ranking?: Ranking, extra: Partial<DetailInput> = {}) =>
  detail({
    route,
    listed: true,
    recs: recs(ranking),
    pick: { routeId: 'kl', kind: 'best_pick' },
    when: WHEN,
    paused: false,
    recsFailed: false,
    departure: 0,
    lastRidden: null,
    origin: 'https://example.com',
    units: KM,
    ...extra,
  });
const scored = (best: Best, extra: Partial<DetailInput> = {}) => {
  const d = show(ranked(best), extra).scored;
  if (!d) throw new Error('no score');
  return d;
};

test('the best start opens, and choosing another changes the figures but not the pill', () => {
  const ranking = ranked(ride('14:00', 92), {
    alternatives: [ride('14:30', 88), ride('13:30', 71)],
    effectiveWindow: {
      start: '2026-10-31T09:00:00Z',
      end: '2026-10-31T17:00:00Z',
    },
  });
  const first = show(ranking);
  expect(first.pick).toBe('Best pick');
  expect(first.dep).toBe('Sat 31 Oct, 14:00 → ~16:00');
  expect(first.facts).toBe('↔ 23.0 km · 120 m climb · 12% unpaved');
  expect(first.scored).toMatchObject({ score: 92, gold: true });

  const third = show(ranking, { departure: 2 });
  expect(third.pick).toBe('Best pick');
  expect(third.dep).toBe('Sat 31 Oct, 13:30 → ~16:00');
  expect(third.scored).toMatchObject({ score: 71, gold: false });
  expect(third.scored?.departures.map((d) => [d.time, d.selected])).toEqual([
    ['14:00', false],
    ['14:30', false],
    ['13:30', true],
  ]);
  expect(third.scored?.calendar).toMatchObject({
    when: 'Sat 13:30–16:00',
    ride: { url: 'https://example.com/routes/kl?day=2026-10-31' },
  });
});

test('notes: limits first, two drawbacks at most, and never penalty points', () => {
  const { notes } = scored(
    ride('14:00', 60, {
      standards: {
        status: 'below',
        failures: [{ standard: 'maximumGustKph', actual: 52, limit: 40 }],
      },
      drawbacks: [
        'Gust adjustment: 4 points.',
        'Cloud covers most of the route.',
        'Some sections have headwinds above your comfort setting.',
        'Some sections are cooler than your comfort range.',
      ],
    }),
  );
  expect(notes.map((n) => n.icon)).toEqual(['limit', 'cloud', 'wind']);
  expect(notes[0]?.text).toBe('Goes past your limits: gusts 52 km/h.');
});

const water = (extra: Partial<RoadConditions> = {}): RoadConditions => ({
  status: 'partial',
  cyclingM: 22_970,
  distanceM: { wet: 5000, damp: 5000, dry: 8000, unknown: 4970 },
  stretches: [
    { fromM: 0, toM: 5000, condition: 'wet' },
    { fromM: 5000, toM: 10_000, condition: 'damp' },
    { fromM: 10_000, toM: 18_000, condition: 'dry' },
    { fromM: 18_000, toM: 22_970, condition: 'unknown' },
  ],
  meanRainLast24hMm: 6.2,
  scoringApplied: true,
  ...extra,
});

test('surface water is a note only when it lowered the score, and unknown roads stay blank', () => {
  const on = scored(ride('14:00', 80, { roadConditions: water() }));
  expect(on.notes).toEqual([
    { icon: 'water', text: 'Surface water for the first 10 km.' },
  ]);
  expect(on.why).toEndWith('Surface water also lowers this score.');
  expect(on.roads?.segments.map((s) => s.kind)).toEqual(['water', 'dry']);

  const uncounted = scored(
    ride('14:00', 80, { roadConditions: water({ scoringApplied: false }) }),
  );
  expect(uncounted.notes).toEqual([]);
  expect(uncounted.roads?.headline).toBe('Surface water for the first 10 km');

  const unknown = water({ status: 'unknown' });
  expect(
    scored(ride('14:00', 80, { roadConditions: unknown })).roads,
  ).toBeNull();
  expect(scored(ride('14:00', 80)).roads).toBeNull();
});

test('the line under the verdict: how the score moved, and when it was last ridden', () => {
  const moved = { by: -3, changedAt: '2026-10-30T18:05:00Z' };
  expect(
    scored(ride('14:00', 80, { scoreChange: moved }), {
      lastRidden: '2026-10-12',
    }).sub,
  ).toBe('▼ 3 since 18:05 · last ridden 12 Oct');
  expect(
    scored(
      ride('14:00', 80, {
        scoreChange: { by: 2, changedAt: '2026-10-28T09:00:00Z' },
      }),
    ).sub,
  ).toBe('▲ 2 since Wed 28 Oct');
  expect(scored(ride('14:00', 80), { lastRidden: '2026-10-12' }).sub).toBe(
    'Last ridden 12 Oct',
  );
  expect(scored(ride('14:00', 80)).sub).toBe('');
});

test('factors run from the highest score down, and ones the API left out stay out', () => {
  const best = ride('14:00', 80, {
    factors: { wind: 51.4, dryness: 100, temperature: 88, climbing: null },
    conditions: {
      ...ride('14:00', 80).conditions,
      windDistanceFractions: { headwind: 0.3, crosswind: 0.5, tailwind: 0.2 },
    },
  });
  expect(scored(best).factors).toEqual([
    {
      name: 'Rain',
      score: 100,
      text: 'Dry throughout. The highest hourly chance of rain is 4%.',
    },
    { name: 'Temperature', score: 88, text: '8–12° along the way.' },
    {
      name: 'Wind',
      score: 51,
      text: 'Crosswind for 50% of the distance. Gusts peak at 32 km/h.',
    },
  ]);
});

test('a ride with a gap in its forecast keeps its score and leaves out what it can’t draw', () => {
  const best = ride('14:00', 80);
  const gap = scored({
    ...best,
    conditions: {
      ...best.conditions,
      temperatureC: null,
      averageWindSpeedKph: null,
    },
  });
  expect(gap).toMatchObject({
    score: 80,
    temperature: null,
    rain: null,
    wind: null,
  });
  expect(scored(best).wind).toMatchObject({
    title: 'Wind from the west',
    speed: 15,
  });
});

test('without a score, the detail says why', () => {
  const none = (extra: Partial<Ranking['verdict']>) =>
    show(
      ranked(null, {
        verdict: { status: 'incomplete', reason: 'No wind.', ...extra },
      }),
    ).state;
  expect(show(ranked(ride('14:00', 80)), { listed: false })).toMatchObject({
    state: { title: 'Not on your shortlist' },
    scored: null,
    pick: null,
  });
  expect(show(undefined).state?.title).toBe('Checking the forecast…');
  expect(show(undefined, { recs: null }).state?.title).toBe(
    'Checking the forecast…',
  );
  expect(show(undefined, { recs: null, recsFailed: true }).state?.title).toBe(
    "Couldn't check the forecast",
  );
  expect(none({ code: 'missing_elevation' })?.title).toBe(
    'Elevation unavailable',
  );
  expect(none({ status: 'doesnt_fit', reason: 'Too long.' })).toMatchObject({
    title: "Doesn't fit your window",
    text: 'Too long.',
  });
  expect(none({})).toMatchObject({
    title: 'Forecast incomplete',
    text: 'No wind.',
  });
});

test('no elevation leaves the climb out, and only cycle.travel routes link there', () => {
  expect(show(undefined).cycleTravel).toBe(
    'https://cycle.travel/map/journey/1234',
  );
  const plain = { ...route, ascentM: null, source: null, surfaceSummary: null };
  const d = show(undefined, { route: plain });
  expect(d.facts).toBe('↔ 23.0 km');
  expect(d.cycleTravel).toBeNull();
});

test('only a route with a stored line has a GPX file', () => {
  expect(show(undefined).gpx).toBe(true);
  const bare = { ...route, geometryStatus: 'unavailable' as const };
  expect(show(undefined, { route: bare }).gpx).toBe(false);
});

test('only the list’s pick is the best pick, and only when nothing falls below a limit', () => {
  const ranking = ranked(ride('14:00', 92));
  expect(show(ranking, { pick: null }).pick).toBeNull();
  expect(
    show(ranking, { pick: { routeId: 'other', kind: 'best_pick' } }).pick,
  ).toBeNull();
  expect(
    show(ranking, { pick: { routeId: 'kl', kind: 'best_available' } }).pick,
  ).toBe('Best available');
});

test('a planned ride says so on its own day and window, and never that it’s the best pick', () => {
  const answer = ranked(ride('14:00', 92));
  const plan = { routeId: 'kl', date: '2026-10-31', window: null };
  const on = (extra: Partial<WhenInput>) =>
    show(answer, { when: { ...WHEN, plan, ...extra } });
  expect(show(answer).plan).toEqual({
    text: null,
    action: 'Plan for Sat 31 Oct',
  });
  expect(on({})).toMatchObject({
    pick: 'Planned',
    plan: { text: 'Planned for Sat 31 Oct', action: null },
  });
  expect(on({ day: '2026-11-01' })).toMatchObject({
    pick: null,
    plan: { action: 'Move Plan to Sun 1 Nov' },
  });
  expect(on({ window: 'daylight' })).toMatchObject({
    pick: null,
    plan: { action: 'Update Plan' },
  });
});

test('a plan stays on the page without a score, but not while paused or off the shortlist', () => {
  const when = {
    ...WHEN,
    plan: { routeId: 'kl', date: '2026-10-31', window: null },
  };
  expect(show(undefined, { when }).plan).toEqual({
    text: 'Planned for Sat 31 Oct',
    action: null,
  });
  expect(show(undefined).plan).toBeNull();
  expect(show(undefined, { when, paused: true }).plan).toBeNull();
  expect(show(undefined, { when, listed: false }).plan).toBeNull();
});

test('a day the forecast doesn’t reach says so, and keeps the other days to choose from', () => {
  const far = {
    ...recs(),
    days: [
      {
        date: '2026-10-31',
        availability: 'none' as const,
        availabilityReason: 'outside_forecast_horizon',
        quality: null,
        best: null,
        selected: false,
      },
    ],
  };
  const shown = show(undefined, { recs: far });
  expect(shown.state).toMatchObject({
    icon: 'gap',
    text: 'No forecast for this day yet.',
  });
  expect(shown.when).not.toBeNull();
});

test('When to Ride goes with an answer: not while waiting, paused, unlisted or without elevation', () => {
  const answer = ranked(ride('14:00', 92));
  expect(show(answer).when?.text).toBe('Usual, 09:00–17:00');
  expect(show(undefined).when).toBeNull();
  expect(show(answer, { listed: false }).when).toBeNull();
  expect(show(answer, { paused: true }).when).toBeNull();
  expect(
    show(
      ranked(null, {
        verdict: {
          status: 'incomplete',
          code: 'missing_elevation',
          reason: '',
        },
      }),
    ).when,
  ).toBeNull();
});

test('a ride that doesn’t fit keeps its card, and any daylight is worth a try unless it’s on', () => {
  const tight = ranked(null, {
    verdict: { status: 'doesnt_fit', reason: 'Too long.' },
  });
  const daylight = (extra: Partial<WhenInput>) =>
    show(tight, { when: { ...WHEN, ...extra } }).state?.tryDaylight;
  expect(show(tight).when).not.toBeNull();
  expect(daylight({})).toBe(true);
  expect(daylight({ window: { start: '10:00', end: '11:00' } })).toBe(true);
  expect(daylight({ window: 'daylight' })).toBe(false);
  expect(daylight({ usual: 'daylight' })).toBe(false);
});

test('a paused route says so, on the shortlist or not', () => {
  for (const listed of [true, false])
    expect(show(undefined, { listed, recs: null, paused: true }).state).toEqual(
      {
        icon: 'paused',
        title: 'Ride On is paused',
        text: 'Resume to see forecasts and scores again.',
      },
    );
});
