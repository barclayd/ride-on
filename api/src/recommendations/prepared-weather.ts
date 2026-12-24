import type {
  ForecastDescriptor,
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
import { compileSeries } from './weather-sampling.ts';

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
  const compile = (descriptor: ForecastDescriptor | undefined) =>
    compileSeries(
      descriptor ? (samples.get(descriptorKey(descriptor)) ?? []) : [],
      parse,
    );
  const scalar = (quantity: WeatherMeasure['quantity']) =>
    required.find(
      (d) => d.kind === 'scalar' && d.measure.quantity === quantity,
    );
  return {
    display,
    components: evidenceLocations(result, required),
    temperature: display.air,
    speed: compile(scalar('wind-speed')),
    direction: compile(scalar('wind-from-direction')),
    gust: compile(scalar('wind-gust')),
    rate: compile(scalar('precipitation-rate')),
    probability: compile(required.find((d) => d.kind === 'probability')),
    cloud: compile(scalar('total-cloud-cover')),
    sky: compile(
      required.find(
        (d) => d.kind === 'category' && d.quantity === 'sky-condition',
      ),
    ),
    precipitationType: compile(precipitationTypeDescriptor),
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
