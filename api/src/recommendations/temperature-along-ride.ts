import { Temporal } from '@js-temporal/polyfill';
import {
  type AppleTemperature,
  appleTemperatureAt,
  displayTemperatureSource,
} from '../climate/apple-temperature.ts';
import { climateCellAt } from '../climate/seasonal.ts';
import type { Route } from '../routes/model.ts';
import type {
  ForecastDescriptor,
  LocationForecastResult,
} from '../weather/contracts.ts';
import { descriptorKey, weatherDescriptors } from '../weather/descriptors.ts';
import { compileTemperature } from './temperature.ts';
import { compileSeries } from './weather-sampling.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const tenth = (value: number) => Math.round(value * 10) / 10;
const rounded = (value: number | null) =>
  value === null ? null : tenth(value);

/** JAG/TI wind chill at rest; no rider airflow or humidity/heat-index term. */
export const windChillC = (airC: number, windKph: number) => {
  if (airC > 10 || windKph <= 4.8) return airC;
  const speed = windKph ** 0.16;
  return 13.12 + 0.6215 * airC - 11.37 * speed + 0.3965 * airC * speed;
};

/** Select exactly the scoring temperature statistic. Display data never becomes
 * a required descriptor and cannot affect source fallback or ride eligibility. */
export const compileDisplayWeather = (
  result: LocationForecastResult,
  required: readonly ForecastDescriptor[],
  parse = Date.parse,
) => {
  const series = result.status === 'unavailable' ? [] : result.series;
  const samples = (descriptor: ForecastDescriptor | undefined) =>
    descriptor
      ? (series.find(
          (s) => descriptorKey(s.descriptor) === descriptorKey(descriptor),
        )?.samples ?? [])
      : [];
  const air = samples(
    required.find(
      (d) => d.kind === 'scalar' && d.measure.quantity === 'air-temperature',
    ),
  );
  const derived =
    result.status !== 'unavailable' &&
    result.provenance.source.providerId === 'met-office-bpf';
  const wind = derived
    ? compileSeries(
        samples(
          required.find(
            (d) => d.kind === 'scalar' && d.measure.quantity === 'wind-speed',
          ),
        ),
        parse,
      )
    : null;
  const feelsLike = wind
    ? air.map((sample) => {
        const speed = wind(parse(sample.validAt));
        return {
          ...sample,
          value:
            sample.value === null || speed === null
              ? null
              : windChillC(sample.value, speed * 3.6),
        };
      })
    : samples(weatherDescriptors.feelsLikeTemperature);
  const amount = samples(weatherDescriptors.precipitationAmount).filter(
    (s) =>
      s.time.kind === 'period' &&
      s.time.aggregation === 'accumulation' &&
      parse(s.time.range.end) - parse(s.time.range.start) === HOUR,
  );
  return {
    air: compileTemperature(air, parse),
    feelsLike: compileTemperature(feelsLike, parse),
    hasFeelsLike: feelsLike.some((sample) => sample.value !== null),
    feelsLikeBasis: derived ? ('derived' as const) : ('provider' as const),
    precipitationAmount: compileSeries(amount, parse),
  };
};
type DisplayWeather = ReturnType<typeof compileDisplayWeather>;

/** Raw calendar-month values, unlike the mid-month interpolation used by scoring. */
export const usualClimateFor = (
  route: Route,
  date: string,
  apple?: AppleTemperature,
) => {
  const month = Temporal.PlainDate.from(date).month;
  let covered = 0;
  let high = 0;
  let low = 0;
  let hasUk = false;
  let hasApple = false;
  for (const leg of route.legs) {
    const cell = climateCellAt(leg.coordinate);
    const other = cell ? undefined : appleTemperatureAt(apple, leg.coordinate);
    const maximum = cell?.maximumC[month - 1] ?? other?.averageHighC;
    const minimum = cell?.minimumC[month - 1] ?? other?.averageLowC;
    if (maximum === undefined || minimum === undefined) continue;
    hasUk ||= !!cell;
    hasApple ||= !!other;
    const distance = leg.toM - leg.fromM;
    covered += distance;
    high += maximum * distance;
    low += minimum * distance;
  }
  return covered === 0
    ? null
    : {
        month,
        averageHighC: tenth(high / covered),
        averageLowC: tenth(low / covered),
        bandHalfWidthC: 2.5,
        method: 'monthly-diurnal-estimate' as const,
        coveredDistanceFraction: Math.min(1, covered / route.distanceM),
        source: displayTemperatureSource(hasUk, hasApple),
      };
};
type UsualClimate = ReturnType<typeof usualClimateFor>;

export const usualTemperatureC = (hour: number, low: number, high: number) => {
  const fraction =
    hour < 5 || hour > 21
      ? 0
      : hour <= 15
        ? (1 - Math.cos((Math.PI * (hour - 5)) / 10)) / 2
        : (1 + Math.cos((Math.PI * (hour - 15)) / 6)) / 2;
  return low + (high - low) * fraction;
};
const localHour = (at: number, timeZone: string) => {
  const local = Temporal.Instant.fromEpochMilliseconds(
    Math.trunc(at),
  ).toZonedDateTimeISO(timeZone);
  return (
    local.hour +
    local.minute / 60 +
    local.second / 3600 +
    local.millisecond / HOUR
  );
};

// Many rides share timestamps. Cache only the wall-clock hour, never the
// climate value, which varies by route. Each comparison owns its own cache.
export const createLocalHourLookup = () => {
  const zones = new Map<string, Map<number, number>>();
  return (at: number, timeZone: string) => {
    let hours = zones.get(timeZone);
    if (!hours) {
      hours = new Map();
      zones.set(timeZone, hours);
    }
    const ms = Math.trunc(at);
    const known = hours.get(ms);
    if (known !== undefined) return known;
    const h = localHour(ms, timeZone);
    if (hours.size < 4096) hours.set(ms, h);
    return h;
  };
};

export const usualTemperatureAt = (
  at: number,
  usual: NonNullable<UsualClimate>,
  timeZone: string,
  hour = localHour,
) =>
  usualTemperatureC(hour(at, timeZone), usual.averageLowC, usual.averageHighC);

type ValuePoint = { at: number; value: number | null };
/** Integrate piecewise-linear evidence, never bridge an unknown interval. */
export const timeWeightedMean = (
  points: readonly ValuePoint[],
): number | null => {
  let integral = 0;
  let duration = 0;
  for (let i = 1; i < points.length; i++) {
    const left = points[i - 1];
    const right = points[i];
    if (!left || !right || left.value === null || right.value === null)
      return null;
    const span = right.at - left.at;
    integral += ((left.value + right.value) / 2) * span;
    duration += span;
  }
  return duration > 0 ? integral / duration : null;
};
export type TemperaturePoint = [
  minutes: number,
  airC: number | null,
  feelsLikeC: number | null,
  usualC: number | null,
];

/** Materialize only returned departures. Work is bounded by route sections and
 * hourly knots, not all searched slots or every second of a ride. */
export const temperatureAlongRideFor = (
  route: Route,
  departure: number,
  finish: number,
  weather: ReadonlyMap<string, DisplayWeather>,
  usual: UsualClimate,
  timeZone: string,
  hour = createLocalHourLookup(),
) => {
  const duration = finish - departure;
  const sections = route.legs.map((leg) => ({
    start: departure + (duration * leg.fromM) / route.distanceM,
    end: departure + (duration * leg.toM) / route.distanceM,
    weather: weather.get(leg.weatherLocationId),
  }));
  const hasFeelsLike = sections.some(
    (section) => section.weather?.hasFeelsLike,
  );
  type Section = (typeof sections)[number];
  type Reading = {
    at: number;
    air: number | null;
    feels: number | null;
    basis: DisplayWeather['feelsLikeBasis'] | null;
  };
  const reading = (section: Section | undefined, at: number): Reading => ({
    at,
    air: section?.weather?.air.at(at) ?? null,
    feels: section?.weather?.feelsLike.at(at) ?? null,
    basis: section?.weather?.feelsLikeBasis ?? null,
  });
  const readings = new Map<number, Reading>();
  const put = (point: Reading) => readings.set(point.at, point);
  let index = 0;
  const at = (time: number) => {
    while (
      index + 1 < sections.length &&
      (sections[index]?.end ?? Infinity) <= time
    )
      index++;
    const section = sections[index];
    return reading(
      time === finish
        ? sections.at(-1)
        : section && section.start <= time && time < section.end
          ? section
          : undefined,
      time,
    );
  };
  const regular: ValuePoint[] = [];
  for (let time = departure; time < finish; time += 10 * MINUTE) {
    put(at(time));
    regular.push({
      at: time,
      value: usual ? usualTemperatureAt(time, usual, timeZone, hour) : null,
    });
  }
  put(at(finish));
  regular.push({
    at: finish,
    value: usual ? usualTemperatureAt(finish, usual, timeZone, hour) : null,
  });
  const extrema: Partial<
    Record<'airMin' | 'airMax' | 'feelsMin' | 'feelsMax', Reading>
  > = {};
  const bases = new Set<DisplayWeather['feelsLikeBasis']>();
  // One break per contiguous gap, regardless of how many route legs it spans.
  const missingMask = (point: Reading) =>
    Number(point.air === null) +
    2 * Number(point.feels === null && hasFeelsLike);
  let previous: Reading | undefined;
  let airIntegral = 0;
  let airComplete = true;
  // Walk only knots inside each section. Fold the trapezoids directly
  // instead of allocating a list of readings for every leg.
  const times: number[] = [];
  for (const section of sections) {
    times.length = 0;
    const { start, end, weather: site } = section;
    if (site) {
      for (const series of [site.air, site.feelsLike]) {
        for (
          let i = series.indexAt(start);
          i < series.sampleTimes.length;
          i++
        ) {
          const knot = series.sampleTimes[i];
          if (knot === undefined || knot >= end) break;
          if (knot > start) times.push(knot);
        }
      }
    }
    if (times.length > 1) times.sort((a, b) => a - b);
    times.push(end);
    let last: Reading | undefined;
    let area = 0,
      span = 0;
    const take = (value: Reading) => {
      if (last) {
        if (last.air === null || value.air === null) airComplete = false;
        else {
          const dt = value.at - last.at;
          area += ((last.air + value.air) / 2) * dt;
          span += dt;
        }
      }
      last = value;
      // Keep the outgoing section's left limit distinct from the entering section
      // at a discontinuity. The at-most-1ms offset is only a chart timestamp.
      const point =
        value.at === section.end && section.end < finish
          ? {
              ...value,
              at: value.at - Math.min(1, (section.end - section.start) / 2),
            }
          : value;
      if (point.feels !== null && point.basis) bases.add(point.basis);
      for (const [field, min, max] of [
        ['air', 'airMin', 'airMax'],
        ['feels', 'feelsMin', 'feelsMax'],
      ] as const) {
        const v = point[field];
        if (v === null) continue;
        if (v < (extrema[min]?.[field] ?? Infinity)) extrema[min] = point;
        if (v > (extrema[max]?.[field] ?? -Infinity)) extrema[max] = point;
      }
      const mask = missingMask(point);
      const before = previous ? missingMask(previous) : 0;
      if (mask !== before) {
        if (previous && mask !== 0) put(previous);
        put(point);
      }
      previous = point;
    };
    take(reading(section, start));
    let left = start;
    for (const right of times) {
      if (right === left) continue;
      // A missing reading between two exact samples must break the trace.
      const mid = reading(section, (left + right) / 2);
      if (mid.air === null || mid.feels === null) take(mid);
      take(reading(section, right));
      left = right;
    }
    if (span <= 0) airComplete = false;
    else airIntegral += (area / span) * (end - start);
  }
  for (const point of Object.values(extrema)) put(point);
  const usualMean = usual ? timeWeightedMean(regular) : null;
  return {
    points: [...readings.values()]
      .sort((a, b) => a.at - b.at)
      .map(
        (point): TemperaturePoint => [
          (point.at - departure) / MINUTE,
          rounded(point.air),
          rounded(point.feels),
          usual
            ? tenth(usualTemperatureAt(point.at, usual, timeZone, hour))
            : null,
        ],
      ),
    feelsLikeBasis:
      bases.size === 0
        ? null
        : bases.size === 1
          ? ([...bases][0] ?? null)
          : ('mixed' as const),
    usual: usual
      ? {
          ...usual,
          differenceC:
            airComplete && usualMean !== null && duration > 0
              ? tenth(airIntegral / duration - usualMean)
              : null,
        }
      : null,
  };
};
