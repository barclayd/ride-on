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
import { TemperatureChart } from '../worker/wasm.ts';
import { compileTemperature } from './temperature.ts';
import { compileSeries } from './weather-sampling.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const tenth = (value: number) => Math.round(value * 10) / 10;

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

export const createTemperatureChart = (
  route: Route,
  weather: ReadonlyMap<string, DisplayWeather>,
) => {
  const geometry: number[] = [];
  const sites = new Map<DisplayWeather, number>();
  for (const leg of route.legs) {
    const site = weather.get(leg.weatherLocationId);
    if (site && !sites.has(site)) sites.set(site, sites.size);
    geometry.push(
      leg.fromM,
      leg.toM,
      site ? (sites.get(site) ?? Infinity) : Infinity,
    );
  }
  const chart = new TemperatureChart(geometry, route.distanceM);
  try {
    for (const site of sites.keys())
      chart.addSite(
        site.air.column,
        site.feelsLike.column,
        site.feelsLikeBasis === 'derived',
        site.hasFeelsLike,
      );
    return chart;
  } catch (error) {
    chart.free();
    throw error;
  }
};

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
  prepared?: TemperatureChart,
) => {
  const chart = prepared ?? createTemperatureChart(route, weather);
  let trace: Float64Array;
  try {
    trace = chart.trace(departure, finish);
  } finally {
    if (!prepared) chart.free();
  }
  const regular: ValuePoint[] = [];
  if (usual) {
    for (let at = departure; at < finish; at += 10 * MINUTE) {
      regular.push({
        at,
        value: usualTemperatureAt(at, usual, timeZone, hour),
      });
    }
    regular.push({
      at: finish,
      value: usualTemperatureAt(finish, usual, timeZone, hour),
    });
  }
  const usualMean = timeWeightedMean(regular);
  const airMean = trace[0] ?? NaN;
  const bases = [null, 'provider', 'derived', 'mixed'] as const;
  const points: TemperaturePoint[] = [];
  for (let i = 2; i < trace.length; i += 3) {
    const at = trace[i] ?? NaN;
    const air = trace[i + 1] ?? NaN;
    const feels = trace[i + 2] ?? NaN;
    points.push([
      (at - departure) / MINUTE,
      Number.isNaN(air) ? null : tenth(air),
      Number.isNaN(feels) ? null : tenth(feels),
      usual ? tenth(usualTemperatureAt(at, usual, timeZone, hour)) : null,
    ]);
  }
  return {
    points,
    feelsLikeBasis: bases[trace[1] ?? 0] ?? null,
    usual: usual
      ? {
          ...usual,
          differenceC:
            Number.isFinite(airMean) && usualMean !== null && finish > departure
              ? tenth(airMean - usualMean)
              : null,
        }
      : null,
  };
};
