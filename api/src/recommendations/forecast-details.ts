import type { Route } from '../routes/model.ts';
import type {
  ForecastDescriptor,
  ForecastSeries,
  LocationForecastResult,
} from '../weather/contracts.ts';
import { descriptorKey } from '../weather/descriptors.ts';
import { compileTimeIndex } from '../weather/forecast-time.ts';

type Visit = { start: number; end: number };

// Validity times are sorted, but a provider can label gusts at the start,
// centre or end of their period. Allow the largest offset on either side,
// plus the neighbouring knots for interpolated temperatures. The exact
// overlap checks below still handle gaps and return visits to the same site.
const indexSeries = (series: ForecastSeries, parse: typeof Date.parse) => {
  let before = 0,
    after = 0;
  const times = series.samples.map(({ validAt, time }) => {
    const at = parse(validAt);
    if (time.kind === 'period') {
      before = Math.max(before, parse(time.range.end) - at);
      after = Math.max(after, at - parse(time.range.start));
    }
    return at;
  });
  const index = compileTimeIndex(times);
  return (start: number, end: number) =>
    series.samples.slice(
      Math.max(0, index(start - before) - 1),
      index(end + after + 1) + 1,
    );
};

export const createDetailWindow = (parse: typeof Date.parse) => {
  const indices = new WeakMap<ForecastSeries, ReturnType<typeof indexSeries>>();
  return (series: ForecastSeries | undefined, visits: Visit[]) => {
    const first = visits[0],
      last = visits.at(-1);
    if (!series || !first || !last) return [];
    let window = indices.get(series);
    if (!window) {
      window = indexSeries(series, parse);
      indices.set(series, window);
    }
    return window(first.start, last.end);
  };
};

/** A bounded explanation of one ride, using its selected descriptors and the
 * existing snapshots. No new requests and no whole forecast-horizon export. */
export const forecastDetailsFor = (
  route: Route,
  ride: { departureAt: string; finishAt: string },
  forecasts: ReadonlyMap<string, LocationForecastResult>,
  required: readonly ForecastDescriptor[],
  {
    parse,
    detailWindow,
  }: {
    parse: typeof Date.parse;
    detailWindow: ReturnType<typeof createDetailWindow>;
  },
) => {
  const start = parse(ride.departureAt);
  const duration = parse(ride.finishAt) - start;
  type Forecast = Exclude<LocationForecastResult, { status: 'unavailable' }>;
  type Site = { forecast: Forecast; visits: Visit[] };
  const sites = new Map<string, Site>();
  const byForecast = new Map<Forecast, Site>();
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
        temperatures: detailWindow(temperature, visits)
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
        gusts: detailWindow(gust, visits)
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
