import { cellFor } from '../ground/spatial.ts';
import type { Route } from '../routes/model.ts';
import { appleWeatherAttribution } from '../weather/apple-attribution.ts';
import type { Coordinate } from '../weather/contracts.ts';
import {
  climateSource,
  compileSeasonalNormal,
  displayClimateSource,
  monthlyClimateAt,
} from './seasonal.ts';

export type MonthlyTemperature = {
  maximumC: number[];
  minimumC: number[];
  expiresAt: number;
};
export type MonthlyByCell = ReadonlyMap<string, MonthlyTemperature>;

// Keep a replay limited to the date and cells used in this comparison.
export type AppleTemperature = Readonly<
  Record<
    string,
    {
      normalMaximumC: number;
      averageHighC: number;
      averageLowC: number;
    }
  >
>;

export const temperatureForDate = (
  monthly: MonthlyByCell | undefined,
  routes: readonly Route[],
  date: string,
): AppleTemperature | undefined => {
  if (!monthly?.size) return undefined;
  const normal = compileSeasonalNormal(date);
  const index = Number(date.slice(5, 7)) - 1;
  const result: Record<string, AppleTemperature[string]> = {};
  for (const route of routes) {
    for (const leg of route.legs) {
      const id = cellFor(leg.coordinate).id;
      if (result[id] || monthlyClimateAt(leg.coordinate)) continue;
      const cell = monthly.get(id);
      if (!cell) continue;
      const normalMaximumC = normal(cell.maximumC);
      const averageHighC = cell.maximumC[index];
      const averageLowC = cell.minimumC[index];
      if (
        normalMaximumC !== null &&
        averageHighC !== undefined &&
        averageLowC !== undefined
      )
        result[id] = { normalMaximumC, averageHighC, averageLowC };
    }
  }
  return Object.keys(result).length ? result : undefined;
};

export const appleTemperatureAt = (
  apple: AppleTemperature | undefined,
  coordinate: Coordinate,
) => apple?.[cellFor(coordinate).id];

const appleSource = {
  version: 'weatherkit-v2-monthly-temperature-1970-v1',
  referencePeriod: 'Since 1970',
  attribution: appleWeatherAttribution.notice,
  source: appleWeatherAttribution.url,
  licence:
    'https://developer.apple.com/support/terms/apple-developer-program-license-agreement/',
  providerId: 'apple-weather',
  weatherAttribution: appleWeatherAttribution,
};

// Preserve the existing HadUK metadata on UK-only rides. A cross-border
// route must credit both datasets without attributing Apple data to the OGL.
const combined = (
  local: typeof climateSource | typeof displayClimateSource,
) => ({
  ...appleSource,
  version: `${local.version}+${appleSource.version}`,
  referencePeriod: `HadUK-Grid ${local.referencePeriod}, Apple Weather since 1970`,
  attribution: `${local.attribution} ${appleSource.attribution}`,
  sources: [local, appleSource],
});

export const temperatureSource = (uk: boolean, apple: boolean) =>
  apple
    ? {
        ...(uk ? combined(climateSource) : appleSource),
        statistic: climateSource.statistic,
      }
    : climateSource;

export const displayTemperatureSource = (uk: boolean, apple: boolean) =>
  apple
    ? {
        ...(uk ? combined(displayClimateSource) : appleSource),
        statistics: displayClimateSource.statistics,
      }
    : displayClimateSource;
