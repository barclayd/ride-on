// Pure view-model helpers shared by the popup, the Journeys page and the background.
// Type-only imports keep this loadable by `bun test` without wxt/browser.
import {
  conditionsText,
  failureText,
  NO_FORECAST,
  rainText,
  tempText,
} from '@ride-on/core/conditions';
import {
  addDays,
  clock,
  datesLabel,
  dayOfMonth,
  degrees,
  duration,
  instant,
  localDate,
  longWeekday,
  METRIC,
  MI,
  noon,
  oneDecimal,
  shortDate,
  span,
  type Units,
  validateRange,
  weekday,
} from '@ride-on/core/format';
import { notRecommended } from '@ride-on/core/score';
import type {
  DaySummary,
  Departure,
  NextWindow,
  Outline,
  Preferences,
  PreferencesPatch,
  RecentRides,
  Recommendations,
  Ride,
  RidePlan,
  RideSummary,
  RouteResult,
  RouteSummary,
  StandardsStatus,
  TrackedDeparture,
  Window,
} from '@ride-on/core/types';
import type {
  Checkin,
  Days,
  LocalPrefs,
  Pause,
  Pick,
  Planning,
  Search,
  Shown,
  State,
} from '../lib/state';

type Unit = State['unit'];

// "Tuesday to Friday" for a run of days, else "Tuesday, Wednesday and Friday".
const join = (dates: string[]) => {
  const names = dates.map(longWeekday);
  const last = names.pop() ?? '';
  const run =
    dates.length > 2 &&
    dates.every((date, i) => i === 0 || addDays(dates[i - 1], 1) === date);
  return run
    ? `${names[0]} to ${last}`
    : names.length
      ? `${names.join(', ')} and ${last}`
      : last;
};

export const qualityColour = (score: number) =>
  score >= 75 ? '#8bc61f' : score >= 60 ? '#c9b458' : '#d98b4a';

// The planned dates as the API resolves them (api/src/recommendations/planning.ts); null once passed.
// Next 5 days starts tomorrow: the API's next-five-days, not its next, which starts today.
export const planningDates = (
  planned: Days,
  today: string,
): string[] | null => {
  if (planned.kind !== 'preset') {
    const dates = (
      planned.kind === 'dates'
        ? planned.dates
        : span(planned.start, planned.end)
    ).filter((date) => date >= today);
    return dates.length ? dates : null;
  }
  if (planned.preset === 'today') return [today];
  if (planned.preset === 'tomorrow') return [addDays(today, 1)];
  if (planned.preset === 'next')
    return span(addDays(today, 1), addDays(today, 5));
  const day = noon(today).getUTCDay(); // 0 is Sunday
  if (day === 0) return [today];
  const saturday = addDays(today, 6 - day);
  return [saturday, addDays(saturday, 1)];
};

// Tap a day to add or remove it; gaps stay gaps. Null: the only day stays on.
export const toggleDay = (
  selected: string[] | null,
  date: string,
): Days | null => {
  const dates = selected?.includes(date)
    ? selected.filter((d) => d !== date)
    : [...(selected ?? []), date].sort();
  return dates.length ? { kind: 'dates', dates } : null;
};

export const timeText = (
  planning: Planning,
  daylight: Window | null,
  timeZone: string,
) =>
  planning.time.mode === 'custom'
    ? `${planning.time.start}–${planning.time.end}`
    : daylight
      ? `${clock(daylight.start, timeZone)}–${clock(daylight.end, timeZone)}`
      : 'Daylight hours';

const unavailable = (dates: string[]) =>
  `${join(dates)}${dates.length > 1 ? "'s forecasts aren't" : "'s forecast isn't"} available yet`;
const notYet = (selected: DaySummary[]) =>
  selected
    .filter((d) => d.availabilityReason === 'outside_forecast_horizon')
    .map((d) => d.date);

export const coverageText = (selected: DaySummary[], timeZone: string) => {
  const full = selected.filter((d) => d.availability === 'full');
  const partial = selected.find((d) => d.availability === 'partial');
  const none = notYet(selected);
  if (!partial && !none.length) return null;
  const parts = [];
  if (full.length) parts.push(`${join(full.map((d) => d.date))} available`);
  if (partial) {
    const until = partial.until && clock(partial.until, timeZone);
    parts.push(
      until
        ? `${longWeekday(partial.date)}'s forecast only covers ${until <= '12:00' ? 'the morning' : `up to ${until}`}`
        : `${longWeekday(partial.date)}'s forecast is missing some weather details or hours along your routes`,
    );
  }
  if (none.length) parts.push(unavailable(none));
  const text = `${parts.join('; ')}.`;
  return text[0].toUpperCase() + text.slice(1);
};

// A day strip tile from the API's summary of that day; '–' until it arrives.
export const tile = (
  d: DaySummary | undefined,
  timeZone: string,
  u: Units = METRIC,
) => {
  const blank = { kind: 'full', label: '–', title: undefined, quality: null };
  if (!d) return blank;
  if (d.availability === 'none') {
    const [label, title] = NO_FORECAST[d.availabilityReason] ?? [
      'No data',
      'Forecast unavailable',
    ];
    return { kind: 'none', label, title, quality: null };
  }
  const until = d.until && clock(d.until, timeZone);
  return d.availability === 'partial'
    ? {
        kind: 'partial',
        label: until ? `To ${until}` : 'Partial',
        title: until
          ? `Forecast up to ${until}`
          : 'Some weather details or hours are missing along your routes',
        quality: d.quality,
      }
    : {
        ...blank,
        label:
          d.temperatureMaxC === null
            ? '–'
            : `${degrees(d.temperatureMaxC, u)}°`,
        quality: d.quality,
      };
};

export type CardState = 'meets' | 'below' | 'incomplete' | 'nofit' | 'pending';
export type Card = {
  routeId: string;
  name: string;
  km: number;
  metres: number; // unrounded, the scale for stretches along the route
  state: CardState;
  flag: 'Best pick' | 'Best available' | null;
  chip: string; // the Journeys row chip
  when: string | null;
  duration: string | null;
  weather: string | null;
  reason: string | null;
  drawbacks: string[];
  trade: string[];
  coverage: string | null;
  score: number | null;
  best: Departure | null;
  outline: Outline | null; // the route sketch's shape (docs/extension-api-brief-v7.md)
  recent: boolean; // shares roads with recent rides, so scored a little lower
  // docs/extension-api-brief-v13.md: the ride with alerts stays on its time; a better one is offered.
  fixed: TrackedDeparture | null;
  better: Departure | null;
};
export type Banner = 'provider' | 'nomatch' | 'incomplete' | 'distance';
export type Results = {
  status: StandardsStatus;
  cards: Card[];
  banners: Banner[];
  coverageWarn: boolean;
  daylight: Window | null;
};

const STATES: Record<RouteResult['verdict']['status'], CardState> = {
  meets: 'meets',
  below_minimums: 'below',
  doesnt_fit: 'nofit',
  incomplete: 'incomplete',
};

// Cards in the API's order: ranked rides, then those it couldn't rank, then any it hasn't answered for yet.
export const buildResults = (
  routeIds: string[],
  routes: Record<string, RouteSummary>,
  recs: Recommendations | null,
  selected: DaySummary[],
  timeZone: string,
  u: Units = METRIC,
): Results => {
  const list = recs ? [...recs.rankings, ...recs.unranked] : [];
  const byRoute = new Map(list.map((r) => [r.routeId, r]));
  const position = (id: string) => {
    const i = list.findIndex((r) => r.routeId === id);
    return i < 0 ? list.length : i;
  };
  const ids = [...routeIds].sort((a, b) => position(a) - position(b));
  const none = notYet(selected);
  const pick = recs?.recommendation;

  const cards = ids.map((id): Card => {
    const r = byRoute.get(id);
    const route = routes[id];
    const base = {
      routeId: id,
      name: r?.routeName ?? route?.name ?? 'Route',
      km: Math.round(r?.distanceKm ?? (route?.distanceM ?? 0) / 1000),
      metres: r?.distanceKm ? r.distanceKm * 1000 : (route?.distanceM ?? 0),
      flag: null,
      when: null,
      duration: null,
      weather: null,
      reason: null,
      drawbacks: [],
      trade:
        r?.distanceFit?.status === 'below_range'
          ? ['Shorter than your preferred range']
          : r?.distanceFit?.status === 'above_range'
            ? ['Longer than your preferred range']
            : [],
      coverage: null,
      score: null,
      best: null,
      outline: r?.outline ?? null,
      recent: false,
      fixed: r?.trackedDeparture ?? null,
      better: r?.betterDeparture ?? null,
    };
    if (!r)
      return selected.length && none.length === selected.length
        ? {
            ...base,
            state: 'incomplete',
            chip: 'Forecast incomplete',
            reason: `Can't be assessed. ${unavailable(none)}.`,
          }
        : {
            ...base,
            state: 'pending',
            chip: 'Checking…',
            reason: 'Checking the forecast…',
          };
    const state = STATES[r.verdict.status];
    if (r.best) {
      const b = r.best;
      return {
        ...base,
        state,
        flag:
          pick?.routeId === id && !notRecommended(Math.round(b.score))
            ? pick.kind === 'best_pick'
              ? 'Best pick'
              : 'Best available'
            : null,
        chip:
          state === 'meets'
            ? `${weekday(b.date)} ${dayOfMonth(b.date)} · ${clock(b.departureAt, timeZone)}`
            : state === 'below'
              ? 'Below minimums'
              : 'Forecast incomplete',
        when: `${shortDate(b.date)} · depart ${clock(b.departureAt, timeZone)} · finish ~${clock(b.finishAt, timeZone)}`,
        weather: `At ride time: ${conditionsText(b.conditions, u)}`,
        drawbacks: b.standards.failures.map((f) => failureText(f, timeZone, u)),
        coverage:
          [
            ...(state === 'incomplete'
              ? ["Partial assessment: some limits couldn't be checked."]
              : []),
            ...(b.sunshineAssessment &&
            b.sunshineAssessment.status !== 'complete'
              ? ['Sunshine is uncertain for this ride.']
              : []),
          ].join(' ') || null,
        score: Math.round(b.score),
        best: b,
        recent:
          b.recentRides?.status === 'assessed' &&
          b.recentRides.penaltyPoints > 0,
      };
    }
    // The time alerts fixed (API 0.40.0), when the API can't score it, says why.
    const pin =
      r.trackedDeparture?.status === 'unavailable' ? r.trackedDeparture : null;
    if (pin?.reasonCode === 'pinned_departure_no_longer_fits')
      return {
        ...base,
        state: 'nofit',
        chip: "Doesn't fit daylight",
        duration: `Estimated ride time ${duration(r.estimatedDurationMinutes)}`,
        reason: `Leaving at ${clock(pin.departureAt, timeZone)}, the ride no longer fits in daylight.`,
      };
    if (
      pin?.reasonCode === 'route_unavailable' ||
      r.verdict.code === 'route_unavailable'
    )
      return {
        ...base,
        state: 'incomplete',
        chip: 'Route unavailable',
        reason: "Can't be assessed. This route is no longer available.",
      };
    if (state === 'nofit') {
      const w = r.effectiveWindow;
      return {
        ...base,
        state,
        chip: "Doesn't fit window",
        duration: `Estimated ride time ${duration(r.estimatedDurationMinutes)}`,
        reason: w
          ? `Your window, ${clock(w.start, timeZone)}–${clock(w.end, timeZone)}, allows ${duration((Date.parse(w.end) - Date.parse(w.start)) / 60_000)}.`
          : (r.issues[0] ?? null),
      };
    }
    // ponytail: the API drops the whole ride rather than scoring weather alone (docs/extension-api-brief-v2.md).
    const noElevation = r.verdict.code === 'missing_elevation';
    return {
      ...base,
      state: 'incomplete',
      chip: 'Forecast incomplete',
      trade: noElevation
        ? [...base.trade, "No elevation data, so climbing isn't scored"]
        : base.trade,
      reason: noElevation
        ? "Can't be assessed without elevation data while you have a climbing preference."
        : none.length
          ? `Can't be assessed. ${unavailable(none)}.`
          : r.issues.includes('outside-forecast-horizon')
            ? "Can't be assessed. The forecast doesn't cover this ride yet."
            : "Can't be assessed. The forecast is unavailable right now.",
    };
  });

  const status = recs?.minimumStandardsStatus ?? 'not_configured';
  const fits = ids.flatMap((id) => {
    const r = byRoute.get(id);
    return r ? [r.distanceFit] : [];
  });
  const banners: Banner[] = [];
  // The provider itself failed: say so instead of the vaguer 'incomplete'.
  const down = selected.some(
    (d) => d.availabilityReason === 'provider_unavailable',
  );
  if (down) banners.push('provider');
  if (status === 'none_meet') banners.push('nomatch');
  if (status === 'unknown' && !down) banners.push('incomplete');
  if (fits.length && fits.every((f) => f && f.status !== 'within_range'))
    banners.push('distance');
  const sun = selected.find((d) => d.daylight)?.daylight;
  return {
    status,
    cards,
    banners,
    coverageWarn:
      selected.some((d) => d.availability === 'partial') ||
      ids.some((id) => (byRoute.get(id)?.departuresUnknown ?? 0) > 0),
    daylight: sun ? { start: sun.sunrise, end: sun.sunset } : null,
  };
};

export const usualSearch = (p: Preferences, unit: Unit): Search => {
  const k = unit === 'mi' ? MI : 1;
  const [min, max] = p.distance
    ? [p.distance.minKm, p.distance.maxKm]
    : [15, 40];
  return {
    climbing: p.climbing.preference,
    mode: p.distance ? 'range' : 'none',
    from: oneDecimal(min / k),
    to: oneDecimal(max / k),
  };
};

export const searchDiffers = (a: Search, b: Search, unit: Unit) =>
  a.climbing !== b.climbing ||
  a.mode !== b.mode ||
  (a.mode === 'range' &&
    String(validateRange(a.from, a.to, unit).km) !==
      String(validateRange(b.from, b.to, unit).km));

// The per-request override, and the PATCH when saved as usual. An invalid range is left out.
export const searchPatch = (s: Search, unit: Unit): PreferencesPatch => {
  const km = validateRange(s.from, s.to, unit).km;
  return {
    climbing: { preference: s.climbing },
    ...(s.mode === 'none'
      ? { distance: null }
      : km
        ? { distance: { minKm: km[0], maxKm: km[1] } }
        : {}),
  };
};

const CLIMBING = { flatter: 'Flatter', neutral: '', hillier: 'Hillier' };
export const rideSummary = (s: Search, unit: Unit) => {
  const km = s.mode === 'range' ? validateRange(s.from, s.to, unit).km : null;
  const text = [
    km
      ? `${oneDecimal(Number.parseFloat(s.from))}–${oneDecimal(Number.parseFloat(s.to))} ${unit}`
      : '',
    CLIMBING[s.climbing],
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    text + (km && s.climbing === 'flatter' ? ': a shorter, gentler ride' : '')
  );
};

// Preferences tab: one flat draft. Limits switched off keep their last value in this browser.
export type Draft = {
  comfortMinC: number;
  comfortMaxC: number;
  headKph: number;
  crossKph: number;
  gustComfortKph: number;
  preferTailwind: boolean;
  floorOn: boolean;
  floorMode: 'fixed' | 'monthly';
  floorFixedC: number;
  floorMonthsC: number[];
  heatOn: boolean;
  heatC: number;
  rainOn: boolean;
  rainPct: number;
  gustOn: boolean;
  gustKph: number;
};

export const draftFrom = (p: Preferences, local: LocalPrefs): Draft => {
  const m = p.minimumStandards;
  const floor = m.minimumTemperature;
  const rain = m.maximumPrecipitationProbability;
  return {
    comfortMinC: p.temperature.comfortMinC,
    comfortMaxC: p.temperature.comfortMaxC,
    headKph: p.wind.comfortableHeadwindKph,
    crossKph: p.wind.comfortableCrosswindKph,
    gustComfortKph: p.wind.comfortableGustKph ?? 35,
    preferTailwind: p.wind.preferTailwind ?? false,
    floorOn: !!floor,
    floorMode: floor?.kind ?? local.floorMode,
    floorFixedC: floor?.kind === 'fixed' ? floor.valueC : local.floorFixedC,
    floorMonthsC:
      floor?.kind === 'monthly'
        ? local.floorMonthsC.map(
            (v, i) => floor.valuesC[String(i + 1)] ?? floor.fallbackC ?? v,
          )
        : local.floorMonthsC,
    heatOn: m.maximumTemperatureC !== undefined,
    heatC: m.maximumTemperatureC ?? local.heatC,
    rainOn: rain !== undefined,
    rainPct: rain !== undefined ? Math.round(rain * 100) : local.rainPct,
    gustOn: m.maximumGustKph !== undefined,
    gustKph: m.maximumGustKph ?? local.gustKph,
  };
};

// The draft owns the sliders and limits. Adaptive scoring is saved separately.
export const draftPatch = (d: Draft): PreferencesPatch => ({
  temperature: { comfortMinC: d.comfortMinC, comfortMaxC: d.comfortMaxC },
  wind: {
    comfortableHeadwindKph: d.headKph,
    comfortableCrosswindKph: d.crossKph,
    comfortableGustKph: d.gustComfortKph,
    preferTailwind: d.preferTailwind,
  },
  minimumStandards: {
    minimumTemperature: !d.floorOn
      ? null
      : d.floorMode === 'fixed'
        ? { kind: 'fixed', valueC: d.floorFixedC }
        : {
            kind: 'monthly',
            valuesC: Object.fromEntries(
              d.floorMonthsC.map((v, i) => [String(i + 1), v]),
            ),
            fallbackC: null,
          },
    maximumTemperatureC: d.heatOn ? d.heatC : null,
    maximumPrecipitationProbability: d.rainOn ? d.rainPct / 100 : null,
    maximumGustKph: d.gustOn ? d.gustKph : null,
  },
});

export const draftLocal = (d: Draft): Partial<LocalPrefs> => ({
  floorMode: d.floorMode,
  floorFixedC: d.floorFixedC,
  floorMonthsC: d.floorMonthsC,
  heatC: d.heatC,
  rainPct: d.rainPct,
  gustKph: d.gustKph,
});

// The sliders and adaptive scoring can both change before the same save or retry.
export const mergePreferenceEdits = (
  earlier: PreferencesPatch | null,
  later: PreferencesPatch | null,
): PreferencesPatch => {
  const merged = { ...earlier, ...later };
  if (earlier?.temperature && later?.temperature)
    merged.temperature = { ...earlier.temperature, ...later.temperature };
  return merged;
};

// What the profile looks like once a patch lands; null removes distance or a minimum.
export const applyPatch = (
  p: Preferences,
  patch: PreferencesPatch,
): Preferences => {
  const minimumStandards: Record<string, unknown> = { ...p.minimumStandards };
  for (const [key, value] of Object.entries(patch.minimumStandards ?? {}))
    if (value === null) delete minimumStandards[key];
    else minimumStandards[key] = value;
  return {
    ...p,
    temperature: { ...p.temperature, ...patch.temperature },
    wind: { ...p.wind, ...patch.wind },
    climbing: patch.climbing ?? p.climbing,
    distance: patch.distance === undefined ? p.distance : patch.distance,
    minimumStandards,
    recentRides: patch.recentRides
      ? ({ ...p.recentRides, ...patch.recentRides } as RecentRides)
      : p.recentRides,
    preferDryRoads: patch.preferDryRoads ?? p.preferDryRoads,
  };
};

// The pause, until the moment it turns back on.
export const activePause = (pause: Pause | null, now: Date) =>
  pause && !(pause.resumesAt && Date.parse(pause.resumesAt) <= now.getTime())
    ? pause
    : null;

export const zoneOf = (user: State['user']) =>
  user?.settings.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

// Everything the popup and page render, from the stored state.
export const viewOf = (state: State, now: Date) => {
  const { user, planning, expired, recs } = state;
  const timeZone = zoneOf(user);
  const today = localDate(now, timeZone);
  const paused = activePause(state.pause, now);
  // An ended window reads as passed until new dates are picked.
  const range = expired ? null : planningDates(planning.days, today);
  const selected = (recs?.days ?? []).filter((d) => range?.includes(d.date));
  const results = buildResults(
    range ? (state.selection?.routeIds ?? []) : [],
    state.routes,
    recs,
    selected,
    timeZone,
    state.units,
  );
  const weather = expired ? state.next?.weather : recs?.weather;
  const at = weather?.retrieval.latestAt;
  const passed =
    expired?.dates ??
    (planning.days.kind === 'dates'
      ? planning.days.dates
      : planning.days.kind === 'range'
        ? span(planning.days.start, planning.days.end)
        : null);
  return {
    timeZone,
    today,
    strip: Array.from({ length: 7 }, (_, i) => {
      const date = addDays(today, i);
      return {
        date,
        ...tile(
          recs?.days.find((d) => d.date === date),
          timeZone,
          state.units,
        ),
      };
    }),
    range,
    passed,
    selected,
    datesText: datesLabel(range ?? passed ?? []),
    timeText: timeText(
      expired ? { ...planning, time: expired.time } : planning,
      results.daylight,
      timeZone,
    ),
    retrieved: at ? clock(at, timeZone) : null,
    provider:
      state.providers.find((p) => p.id === user?.weatherProviderId)?.name ??
      'Your forecast provider',
    paused,
    ...results,
    banners: range && !paused ? results.banners : [],
    // Paused: every tracked ride in tracked order, without scores.
    ...(paused && {
      cards: buildResults(
        state.selection?.routeIds ?? [],
        state.routes,
        null,
        [],
        timeZone,
        state.units,
      ).cards,
      coverageWarn: false,
    }),
  };
};

// The window on screen now, kept so the next open can tell it has ended.
// Alerts moved to another time (handoff v11, 30c): the route shows it, fixed, until the API ranks
// again. Its score and conditions are the API's, from the suggestion or the tile before.
export const pinDeparture = (
  recs: Recommendations,
  routeId: string,
  departure: Departure,
  trackedRideId: string,
): Recommendations => {
  const pin = (r: RouteResult): RouteResult =>
    r.routeId !== routeId || r.best?.departureAt === departure.departureAt
      ? r
      : {
          ...r,
          status: 'assessed',
          best: { ...departure, scoreChange: null },
          trackedDeparture: {
            trackedRideId,
            departureAt: departure.departureAt,
            finishAt: departure.finishAt,
            status: 'assessed',
            reasonCode: null,
          },
          betterDeparture: null,
          verdict: {
            status:
              departure.standards.status === 'below'
                ? 'below_minimums'
                : departure.standards.status === 'unknown'
                  ? 'incomplete'
                  : 'meets',
            code: r.verdict.code,
          },
        };
  return {
    ...recs,
    rankings: recs.rankings.map(pin),
    unranked: recs.unranked.map(pin),
  };
};

export const shownOf = (state: State, now: Date): Shown | null => {
  const { recs } = state;
  if (!recs?.range) return null;
  const view = viewOf({ ...state, expired: null, pause: null }, now);
  const { time } = state.planning;
  const last = recs.range.end;
  const ends = [
    recs.days.find((d) => d.date === last)?.daylight?.sunset,
    time.mode === 'custom' ? instant(last, time.end, recs.timeZone) : null,
  ].flatMap((at) => (at ? [Date.parse(at)] : []));
  return {
    dates: recs.range.dates,
    time,
    endsAt: ends.length
      ? new Date(Math.min(...ends)).toISOString()
      : instant(addDays(last, 1), '00:00', recs.timeZone),
    // Cards with a departure lead, so their order is the pick rank.
    picks: view.cards.flatMap(({ routeId, best }, i): Pick[] =>
      best
        ? [
            {
              routeId,
              date: best.date,
              departureAt: best.departureAt,
              finishAt: best.finishAt,
              conditions: best.conditions,
              rank: i + 1,
            },
          ]
        : [],
    ),
    meta: {
      generatedAt: recs.generatedAt,
      algorithmVersion: recs.algorithmVersion,
      attribution: recs.weather.attribution,
    },
  };
};

export const ended = (shown: Shown, now: Date) =>
  now.getTime() >= Date.parse(shown.endsAt);

// A check-in is settled once one of the window's picks has a ride on its day.
export const logged = (date: string, picks: Pick[], rides: Ride[]) =>
  rides.some(
    (r) => r.riddenOn === date && picks.some((p) => p.routeId === r.routeId),
  );

// What was shown for this route on the check-in day. Null when it wasn't a pick,
// or the API would refuse it (no attribution, or planned after it left).
export const planFor = (checkin: Checkin, routeId: string): RidePlan | null => {
  const pick = checkin.picks.find(
    (p) => p.routeId === routeId && p.date === checkin.date,
  );
  const { meta } = checkin;
  if (
    !pick ||
    !meta.attribution.length ||
    Date.parse(meta.generatedAt) > Date.parse(pick.departureAt)
  )
    return null;
  return {
    schemaVersion: 1,
    departureAt: pick.departureAt,
    finishAt: pick.finishAt,
    conditions: pick.conditions,
    pickRank: pick.rank,
    generatedAt: meta.generatedAt,
    algorithmVersion: meta.algorithmVersion,
    weather: { attribution: meta.attribution },
  };
};

const partOfDay = (time: string) =>
  time < '12:00' ? 'morning' : time < '17:00' ? 'afternoon' : 'evening';

// "This morning, Sat 11 Oct", "Yesterday, Fri 10 Oct" or the date.
export const checkinDay = (pick: Pick, today: string, timeZone: string) => {
  const date = localDate(pick.departureAt, timeZone);
  return date === today
    ? `This ${partOfDay(clock(pick.departureAt, timeZone))}, ${shortDate(date)}`
    : date === addDays(today, -1)
      ? `Yesterday, ${shortDate(date)}`
      : shortDate(date);
};

const SUFFIX: Record<string, string> = { one: 'st', two: 'nd', few: 'rd' };
const ordinals = new Intl.PluralRules('en-GB', { type: 'ordinal' });
export const rankText = (rank: number | null) =>
  rank === null
    ? 'not a pick'
    : rank === 1
      ? 'your top pick'
      : `your ${rank}${SUFFIX[ordinals.select(rank)] ?? 'th'} pick`;

// A route's ride tags: today's from its summary, the last before today from either.
export const ridden = (
  summary: RideSummary | undefined,
  rides: Ride[],
  routeId: string,
  today: string,
) => {
  const latest = summary?.lastRiddenOn ?? null;
  return {
    today: latest === today,
    last:
      latest && latest < today
        ? latest
        : (rides
            .filter((r) => r.routeId === routeId && r.riddenOn < today)
            .map((r) => r.riddenOn)
            .sort()
            .pop() ?? null),
  };
};

// The part of day, only when the whole window lies inside it.
const partOf = ({ start, end }: Window) =>
  end <= '12:00'
    ? ' morning'
    : start >= '17:00'
      ? ' evening'
      : start >= '12:00' && end <= '17:00'
        ? ' afternoon'
        : '';

export const windowName = (w: NextWindow) => {
  if (w.kind === 'best_next_days') return 'Best in the next 6 days';
  const part = w.window === 'daylight' ? '' : partOf(w.window);
  return w.kind === 'tomorrow'
    ? `Tomorrow${part}`
    : `Next ${longWeekday(w.date)}${part}`;
};

// The Rides tab heading: Tomorrow morning, Saturday, This weekend.
export const windowLabel = (
  planning: Planning,
  dates: string[],
  today: string,
) => {
  const preset = planning.days.kind === 'preset' && planning.days.preset;
  const [start] = dates;
  const one = dates.length === 1;
  const day = !one
    ? preset === 'weekend'
      ? 'This weekend'
      : preset === 'next'
        ? 'Next 5 days'
        : 'Your dates'
    : start === today
      ? 'Today'
      : start === addDays(today, 1)
        ? 'Tomorrow'
        : longWeekday(start);
  // A part of the day reads well after one day only: Tomorrow morning, not Next 5 days morning.
  return one && planning.time.mode === 'custom'
    ? day + partOf(planning.time)
    : day;
};

// Line 2 of a window card: its dates and times.
export const windowWhen = (
  w: NextWindow,
  after: string,
  today: string,
  timeZone: string,
) => {
  if (w.kind === 'best_next_days')
    return `Any daylight, ${datesLabel(span(addDays(today, 1), addDays(today, 6)))}`;
  const times =
    w.window !== 'daylight'
      ? `${w.window.start}–${w.window.end}`
      : w.effectiveWindow
        ? `${clock(w.effectiveWindow.start, timeZone)}–${clock(w.effectiveWindow.end, timeZone)}`
        : 'Daylight hours';
  const same =
    w.kind !== 'same_weekday'
      ? ''
      : ` · same as ${after === today ? 'today' : after === addDays(today, -1) ? 'yesterday' : shortDate(after)}`;
  return `${shortDate(w.date)} · ${times}${same}`;
};

// Line 3: the top route, its departure and the weather.
export const windowBest = (
  w: NextWindow,
  timeZone: string,
  u: Units = METRIC,
) => {
  const { departureAt, conditions, routeName } = w.best;
  const leave =
    w.kind === 'best_next_days'
      ? `${shortDate(w.date)} ${clock(departureAt, timeZone)}`
      : `leave ${clock(departureAt, timeZone)}`;
  return `${routeName}, ${leave} · ${tempText(conditions, u)} ${rainText(conditions)}`;
};

// Matches GET /rides: newest day first.
export const newest = (a: Ride, b: Ride) =>
  b.riddenOn.localeCompare(a.riddenOn) || a.id.localeCompare(b.id);

// History: "Sat 11 Oct · 35 km". The plan is kept by the API but not shown.
export const rideLine = (ride: Ride) =>
  `${shortDate(ride.riddenOn)} · ${Math.round(ride.route.distanceM / 1000)} km`;
