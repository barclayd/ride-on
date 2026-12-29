import type {
  ForecastDescriptor,
  ForecastSample,
  LocationForecastResult,
  WeatherMeasure,
} from '../weather/contracts.ts';
import { forecastIntervals } from '../weather/coverage.ts';
import {
  descriptorKey,
  precipitationTypeDescriptor,
} from '../weather/descriptors.ts';
import { evidenceLocations } from '../weather/evidence.ts';
import { forecastTimeParser } from '../weather/forecast-time.ts';
import { createDetailWindow } from './forecast-details.ts';
import {
  compileDisplayWeather,
  createLocalHourLookup,
} from './temperature-along-ride.ts';
import { compileSeries, samplePeriod } from './weather-sampling.ts';

const HOUR = 3_600_000;

// Scoring columns use numeric values and NaN for missing data. Only exact
// hourly axes can omit timestamps. A native period must align at both ends.
// Irregular columns preserve the provider's validity and period verbatim.
const scoringForecast = (
  air: ReturnType<typeof compileDisplayWeather>['air'],
  fields: readonly (readonly ForecastSample[])[],
  parse: typeof Date.parse,
) => {
  let size = air.column.length;
  const columns = fields.map((samples) => {
    const first = samples[0];
    const origin = first ? parse(first.validAt) : 0;
    let mode = first && samplePeriod(first, parse) ? 1 : 0;
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      if (!sample) continue;
      const time = origin + i * HOUR;
      const period = samplePeriod(sample, parse);
      if (
        parse(sample.validAt) !== time ||
        (mode === 1
          ? period?.start !== time || period.end !== time + HOUR
          : period !== null)
      ) {
        mode = -1;
        break;
      }
    }
    size += 3 + samples.length * (mode === -1 ? 4 : 1);
    return { samples, origin, mode };
  });
  const data = new Float64Array(size);
  data.set(air.column);
  let offset = air.column.length;
  for (const { samples, origin, mode } of columns) {
    data[offset++] = samples.length;
    data[offset++] = origin;
    data[offset++] = mode;
    if (mode !== -1) {
      for (const sample of samples) data[offset++] = sample.value ?? NaN;
    } else {
      for (const sample of samples) {
        const period = samplePeriod(sample, parse);
        data[offset++] = parse(sample.validAt);
        data[offset++] = sample.value ?? NaN;
        data[offset++] = period?.start ?? NaN;
        data[offset++] = period?.end ?? NaN;
      }
    }
  }
  return data;
};

const compileWeather = (
  result: LocationForecastResult,
  required: readonly ForecastDescriptor[],
  parse: typeof Date.parse,
) => {
  const samples = new Map(
    result.status === 'unavailable'
      ? []
      : result.series.map((s) => [descriptorKey(s.descriptor), s.samples]),
  );
  const display = compileDisplayWeather(result, required, parse);
  const field = (descriptor: ForecastDescriptor | undefined) =>
    descriptor ? (samples.get(descriptorKey(descriptor)) ?? []) : [];
  const scalar = (quantity: WeatherMeasure['quantity']) =>
    required.find(
      (d) => d.kind === 'scalar' && d.measure.quantity === quantity,
    );
  const fields = {
    speed: field(scalar('wind-speed')),
    direction: field(scalar('wind-from-direction')),
    gust: field(scalar('wind-gust')),
    rate: field(scalar('precipitation-rate')),
    probability: field(required.find((d) => d.kind === 'probability')),
    cloud: field(scalar('total-cloud-cover')),
    sky: field(
      required.find(
        (d) => d.kind === 'category' && d.quantity === 'sky-condition',
      ),
    ),
  };
  // Individual diagnostic lookups are lazy. The production search uses only
  // the packed columns and never allocates duplicate point indexes.
  const lookup = (column: readonly ForecastSample[]) => {
    let sampler: ReturnType<typeof compileSeries> | undefined;
    return (at: number) => {
      sampler ??= compileSeries(column, parse);
      return sampler(at);
    };
  };
  return {
    display,
    components: evidenceLocations(result, required),
    temperature: display.air,
    speed: lookup(fields.speed),
    direction: lookup(fields.direction),
    gust: lookup(fields.gust),
    rate: lookup(fields.rate),
    probability: lookup(fields.probability),
    cloud: lookup(fields.cloud),
    sky: lookup(fields.sky),
    scoring: scoringForecast(
      display.air,
      [
        fields.speed,
        fields.direction,
        fields.gust,
        fields.rate,
        fields.probability,
        fields.cloud,
        fields.sky,
      ],
      parse,
    ),
    precipitationType: compileSeries(field(precipitationTypeDescriptor), parse),
  };
};
export type PreparedWeather = ReturnType<typeof compileWeather>;

// Created per comparison, never shared between requests. The snapshot object
// changes when a stricter day TTL marks a forecast stale. Keying by location
// alone would leak both freshness and provider-specific descriptor choices.
export const createComparisonCache = () => {
  const parse = forecastTimeParser();
  const weather = new WeakMap<
    LocationForecastResult,
    { key: string; value: PreparedWeather }
  >();
  const coverage = new WeakMap<
    LocationForecastResult,
    {
      required: readonly ForecastDescriptor[];
      intervals: ReturnType<typeof forecastIntervals>;
    }
  >();
  return {
    parse,
    localHour: createLocalHourLookup(),
    detailWindow: createDetailWindow(parse),
    prepare(required: readonly ForecastDescriptor[]) {
      const key = JSON.stringify(required.map(descriptorKey));
      return (result: LocationForecastResult) => {
        const hit = weather.get(result);
        if (hit?.key === key) return hit.value;
        const value = compileWeather(result, required, parse);
        weather.set(result, { key, value });
        return value;
      };
    },
    coverage(
      result: LocationForecastResult,
      required: readonly ForecastDescriptor[],
    ) {
      const hit = coverage.get(result);
      if (hit?.required === required) return hit.intervals;
      // Missing optional sunshine symbols must not erase otherwise usable hours.
      const essential = required.filter(
        (d) => !(d.kind === 'category' && d.quantity === 'sky-condition'),
      );
      const intervals = forecastIntervals(result, essential, parse);
      coverage.set(result, { required, intervals });
      return intervals;
    },
  };
};
