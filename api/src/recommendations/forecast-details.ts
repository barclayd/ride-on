import type { Route } from '../routes/model.ts';
import type {
  ForecastDescriptor,
  LocationForecastResult,
} from '../weather/contracts.ts';
import { descriptorKey } from '../weather/descriptors.ts';

/** A bounded explanation of one ride, using its selected descriptors and the
 * existing snapshots. No new requests and no whole forecast-horizon export. */
export const forecastDetailsFor = (
  route: Route,
  ride: { departureAt: string; finishAt: string },
  forecasts: ReadonlyMap<string, LocationForecastResult>,
  required: readonly ForecastDescriptor[],
  parse = Date.parse,
) => {
  const start = parse(ride.departureAt);
  const duration = parse(ride.finishAt) - start;
  type Forecast = Exclude<LocationForecastResult, { status: 'unavailable' }>;
  const sites = new Map<
    string,
    { forecast: Forecast; visits: { start: number; end: number }[] }
  >();
  const byForecast = new Map<
    Forecast,
    { forecast: Forecast; visits: { start: number; end: number }[] }
  >();
  for (const leg of route.legs) {
    const forecast = forecasts.get(leg.weatherLocationId);
    if (!forecast || forecast.status === 'unavailable') continue;
    let site = byForecast.get(forecast);
    if (!site) {
      const key = JSON.stringify([
        forecast.provenance.source,
        forecast.location.coordinate,
        forecast.location.sourceLocationId,
        forecast.provenance.retrievedAt,
      ]);
      site = sites.get(key) ?? { forecast, visits: [] };
      byForecast.set(forecast, site);
      sites.set(key, site);
    }
    const visit = {
      start: start + (duration * leg.fromM) / route.distanceM,
      end: start + (duration * leg.toM) / route.distanceM,
    };
    const previous = site.visits.at(-1);
    if (previous?.end === visit.start) previous.end = visit.end;
    else site.visits.push(visit);
  }
  const requiredKeys = new Set(required.map(descriptorKey));
  return {
    temperatureMethod: 'linear-interpolation' as const,
    locations: [...sites.values()].map(({ forecast, visits }) => {
      const series = (quantity: 'air-temperature' | 'wind-gust') =>
        forecast.series.find(
          (s) =>
            s.descriptor.kind === 'scalar' &&
            s.descriptor.measure.quantity === quantity &&
            requiredKeys.has(descriptorKey(s.descriptor)),
        );
      const temperature = series('air-temperature');
      const gust = series('wind-gust');
      const statistic = (descriptor: ForecastDescriptor | undefined) =>
        descriptor?.kind === 'scalar' ? descriptor.statistic : null;
      return {
        source: forecast.provenance.source,
        sourceLocationId: forecast.location.sourceLocationId,
        coordinate: forecast.location.coordinate,
        retrievedAt: forecast.provenance.retrievedAt,
        forecastRunAt: forecast.provenance.forecastRunAt ?? null,
        ...(forecast.series.some((s) => s.evidence)
          ? {
              fieldEvidence: forecast.series.flatMap((s) =>
                s.evidence
                  ? [
                      {
                        descriptor: s.descriptor,
                        sources: s.evidence.flatMap((e) => {
                          const periods = e.periods.filter((p) =>
                            visits.some(
                              (v) =>
                                parse(p.start) < v.end &&
                                parse(p.end) > v.start,
                            ),
                          );
                          return periods.length ? [{ ...e, periods }] : [];
                        }),
                      },
                    ]
                  : [],
              ),
            }
          : {}),
        temperatureStatistic: statistic(temperature?.descriptor),
        gustStatistic: statistic(gust?.descriptor),
        routePeriods: visits.map((v) => ({
          start: new Date(v.start).toISOString(),
          end: new Date(v.end).toISOString(),
        })),
        temperatures: (temperature?.samples ?? [])
          .filter((sample, index, samples) => {
            if (sample.time.kind !== 'instant') return false;
            const at = parse(sample.validAt);
            const before = parse(samples[index - 1]?.validAt ?? sample.validAt);
            const after = parse(samples[index + 1]?.validAt ?? sample.validAt);
            return visits.some(
              (v) =>
                (at >= v.start && at <= v.end) ||
                (at < v.start && after > v.start) ||
                (at > v.end && before < v.end),
            );
          })
          .map((sample) => ({ at: sample.validAt, celsius: sample.value })),
        gusts: (gust?.samples ?? [])
          .filter((sample) => {
            if (
              sample.time.kind !== 'period' ||
              sample.time.aggregation !== 'maximum'
            )
              return false;
            const start = parse(sample.time.range.start),
              end = parse(sample.time.range.end);
            return visits.some((v) => start < v.end && end > v.start);
          })
          .flatMap((sample) =>
            sample.time.kind === 'period'
              ? [
                  {
                    ...sample.time.range,
                    maximumKph:
                      sample.value === null
                        ? null
                        : Math.round(sample.value * 360) / 100,
                  },
                ]
              : [],
          ),
      };
    }),
  };
};
