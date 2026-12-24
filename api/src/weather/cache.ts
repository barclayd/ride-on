import { z } from 'zod';
import type { Env } from '../types.ts';
import type {
  ForecastProvider,
  ForecastRequest,
  ForecastSample,
  LocationForecastResult,
} from './contracts.ts';
import { descriptorKey, optionalDisplayDescriptors } from './descriptors.ts';
import {
  fieldEvidenceSchema,
  provenanceSchema,
  resolvedLocationSchema,
} from './evidence.ts';
import { forecastTimeParser } from './forecast-time.ts';
import { forecastDescriptorSchema, utcInstant } from './validation.ts';

export type ForecastCache = Readonly<{
  get: (key: string) => Promise<string | null>;
  put: (key: string, value: string, ttlSeconds: number) => Promise<void>;
}>;
export const forecastCache = (env: Env): ForecastCache => ({
  get: (key) => env.WEATHER_CACHE.get(key),
  put: (key, value, ttlSeconds) =>
    env.WEATHER_CACHE.put(key, value, { expirationTtl: ttlSeconds }),
});
const range = z.object({ start: utcInstant, end: utcInstant });
export const FORECAST_RETENTION_SECONDS = 12 * 3600;

type Fresh = [
  result: Exclude<LocationForecastResult, { status: 'unavailable' }>,
  request: Pick<ForecastRequest, 'maxAgeSeconds' | 'freshnessBasis'>,
];
const freshnessAt = (...[result, request]: Fresh) =>
  Date.parse(
    (request.freshnessBasis === 'retrieval-time'
      ? result.provenance.retrievedAt
      : result.provenance.forecastRunAt) ?? '',
  );

/** When evidence stops being fresh: retrieval TTL, provider expiry or model age, whichever comes first (NaN without a run time). */
export const forecastStaleAt = (
  ...[result, request, ttlSeconds]: [...Fresh, number]
) =>
  Math.min(
    Date.parse(result.provenance.retrievedAt) + ttlSeconds * 1000,
    result.provenance.expiresAt === undefined
      ? Infinity
      : Date.parse(result.provenance.expiresAt),
    freshnessAt(result, request) + request.maxAgeSeconds * 1000,
  );

/** Retaining evidence does not make it fresh for every requested ride date. */
export const isFreshForecast = (
  result: Fresh[0],
  request: Fresh[1],
  now: number,
  ttlSeconds: number,
) =>
  now >= Date.parse(result.provenance.retrievedAt) &&
  now < forecastStaleAt(result, request, ttlSeconds) &&
  now - freshnessAt(result, request) >= -300_000;
const aggregation = z.enum([
  'mean',
  'minimum',
  'maximum',
  'accumulation',
  'event',
  'categorical-summary',
]);

/** Validated cacheable evidence; offline calibration uses the same snapshot shape. */
const forecastSnapshotSchema = z.object({
  status: z.enum(['complete', 'partial']),
  location: resolvedLocationSchema,
  provenance: provenanceSchema,
  issuedAt: utcInstant.nullable(),
  series: z.array(
    z.object({
      descriptor: forecastDescriptorSchema,
      evidence: z.array(fieldEvidenceSchema).optional(),
      samples: z.array(
        z.object({
          validAt: utcInstant,
          value: z.number().nullable(),
          time: z.discriminatedUnion('kind', [
            z.object({ kind: z.literal('instant'), at: utcInstant }),
            z.object({
              kind: z.literal('period'),
              range,
              aggregation,
            }),
          ]),
        }),
      ),
    }),
  ),
  // Unknown sky symbols are durable missing evidence, not a transport failure.
  // The refinement below still rejects gaps in the other hourly measurements.
  issues: z.array(
    z.object({
      code: z.enum([
        'outside-forecast-horizon',
        'unknown-model-run',
        'missing-data',
      ]),
      message: z.string(),
    }),
  ),
});
const sampleBounds = (
  sample: ForecastSample,
  at: number,
  parse: typeof Date.parse,
) => {
  if (sample.time.kind === 'period') {
    const start = parse(sample.time.range.start),
      end = parse(sample.time.range.end);
    if (sample.time.aggregation !== 'mean' || end - start >= 3_600_000)
      return { start, end };
  }
  return { start: at, end: at + 3_600_000 };
};
const contiguous = (samples: readonly ForecastSample[]) => {
  let previous: ReturnType<typeof sampleBounds> | undefined;
  for (const sample of samples) {
    if (sample.value === null) return false;
    const bounds = sampleBounds(sample, Date.parse(sample.validAt), Date.parse);
    if (
      previous &&
      !(bounds.start >= previous.start && bounds.start <= previous.end)
    )
      return false;
    previous = bounds;
  }
  return samples.length > 0;
};
type Snapshot = z.infer<typeof forecastSnapshotSchema>;
const continuousEssentials = (result: Pick<Fresh[0], 'series' | 'issues'>) =>
  !result.issues.some((i) => i.code === 'missing-data') ||
  (result.series.some(
    (s) =>
      s.descriptor.kind === 'category' &&
      s.descriptor.quantity === 'sky-condition',
  ) &&
    result.series.every(
      ({ descriptor, samples }) =>
        descriptor.kind === 'category' ||
        optionalDisplayDescriptors.some(
          (d) => descriptorKey(d) === descriptorKey(descriptor),
        ) ||
        contiguous(samples),
    ));
export const cachedForecastSchema = forecastSnapshotSchema.refine(
  continuousEssentials,
  'Only missing sunshine may be retained in an otherwise continuous snapshot.',
);

// A typical horizon repeats the same timestamps thousands of times. Store
// one axis only if every field has identical validity times and each period
// ends at the next instant. Keep the final endpoint explicitly and fall back
// to the original snapshot whenever a field has different timing.
const alignedSchema = forecastSnapshotSchema
  .extend({
    format: z.literal('aligned-v1'),
    times: z.array(utcInstant).min(1),
    series: z
      .array(
        forecastSnapshotSchema.shape.series.element
          .omit({ samples: true })
          .extend({
            period: z.object({ aggregation, end: utcInstant }).nullable(),
            values: z.array(z.number().nullable()),
          }),
      )
      .min(1),
  })
  .refine((s) =>
    s.series.every((field) => field.values.length === s.times.length),
  );

const compactSnapshot = (snapshot: Fresh[0]) => {
  const first = snapshot.series[0];
  if (!first?.samples.length) return;
  const times = first.samples.map((sample) => sample.validAt);
  const series = [];
  for (const { samples, ...metadata } of snapshot.series) {
    if (samples.length !== times.length) return;
    const last = samples.at(-1)?.time;
    const period =
      last?.kind === 'period'
        ? { aggregation: last.aggregation, end: last.range.end }
        : null;
    const values = [];
    for (const [i, { validAt, time, value }] of samples.entries()) {
      if (validAt !== times[i]) return;
      if (time.kind === 'instant') {
        if (period || time.at !== validAt) return;
      } else if (
        time.kind !== 'period' ||
        !period ||
        time.aggregation !== period.aggregation ||
        time.range.start !== validAt ||
        time.range.end !== (times[i + 1] ?? period.end)
      )
        return;
      values.push(value);
    }
    series.push({ ...metadata, period, values });
  }
  return { ...snapshot, format: 'aligned-v1', times, series };
};

// Validate each distinct timestamp only once on a cache miss. Packing
// checks that omitted timestamps and statistics are exactly reconstructible.
const snapshotForCache = (result: Fresh[0]) => {
  const compact = compactSnapshot(result);
  if (!compact) return cachedForecastSchema.safeParse(result).data;
  const parsed = alignedSchema.safeParse(compact);
  if (parsed.success && continuousEssentials(result)) return parsed.data;
};

const readSnapshot = (value: unknown): Snapshot | undefined => {
  if (!value || typeof value !== 'object' || !('format' in value))
    return cachedForecastSchema.safeParse(value).data;
  const parsed = alignedSchema.safeParse(value);
  if (!parsed.success) return;
  const { times, series, format: _, ...metadata } = parsed.data;
  const result: Snapshot = {
    ...metadata,
    series: series.map(({ values, period, ...field }) => ({
      ...field,
      samples: times.map((validAt, i) => ({
        validAt,
        value: values[i] ?? null,
        time: period
          ? {
              kind: 'period',
              aggregation: period.aggregation,
              range: { start: validAt, end: times[i + 1] ?? period.end },
            }
          : { kind: 'instant', at: validAt },
      })),
    })),
  };
  return continuousEssentials(result) ? result : undefined;
};

/** Source fallback must assess the requested comparison, not unused prefetched hours. */
const forRequestedRange = (
  result: LocationForecastResult,
  request: ForecastRequest,
  parse: typeof Date.parse,
): LocationForecastResult => {
  if (result.status === 'unavailable') return result;
  const first =
    Math.floor(Date.parse(request.range.start) / 3_600_000) * 3_600_000;
  const last =
    Math.ceil(Date.parse(request.range.end) / 3_600_000) * 3_600_000 -
    3_600_000;
  const covers = request.required.every((descriptor) => {
    const samples =
      result.series.find(
        (s) => descriptorKey(s.descriptor) === descriptorKey(descriptor),
      )?.samples ?? [];
    let firstAt = Infinity,
      lastAt = -Infinity;
    for (const sample of samples) {
      const at = parse(sample.validAt);
      const bounds = sampleBounds(sample, at, parse);
      firstAt = Math.min(firstAt, at, bounds.start);
      lastAt = Math.max(lastAt, at + 3_600_000, bounds.end);
    }
    return firstAt <= first && lastAt >= last + 3_600_000;
  });
  const issues = result.issues.filter(
    (i) => i.code !== 'outside-forecast-horizon',
  );
  if (!covers)
    issues.push({
      code: 'outside-forecast-horizon',
      message:
        'The available snapshot does not cover the full requested range.',
    });
  return { ...result, status: issues.length ? 'partial' : 'complete', issues };
};

export const withForecastCache = (
  provider: ForecastProvider,
  cache: ForecastCache,
  options: {
    now?: () => Date;
    ttlSeconds?: number;
    retentionSeconds?: number;
    /** Site adapters use provider site IDs; route-point IDs are otherwise ignored. */
    keyByLocationId?: boolean;
    forecastHorizonHours?: number;
    onRead?: (hit: boolean) => void;
  } = {},
): ForecastProvider => ({
  ...provider,
  getForecast: async (request, signal) => {
    const originalRequest = request;
    const now = (options.now ?? (() => new Date()))().getTime();
    const ttl = options.ttlSeconds ?? 1200;
    // Fetch a moving horizon on misses, but never put the current clock in its key.
    // Keep a preceding hour for temperature interpolation and instant sampling.
    if (options.forecastHorizonHours !== undefined) {
      const start = Math.floor(now / 3_600_000) * 3_600_000 - 3_600_000;
      request = {
        ...request,
        range: {
          start: new Date(start).toISOString(),
          end: new Date(
            start + options.forecastHorizonHours * 3_600_000,
          ).toISOString(),
        },
      };
    }
    const keys = await Promise.all(
      request.locations.map(async (location) => {
        const encoded = new TextEncoder().encode(
          JSON.stringify({
            source: provider.source,
            coordinate: location.coordinate,
            coverageCoordinates: request.coverageCoordinates?.[location.id],
            locationId: options.keyByLocationId ? location.id : undefined,
            coverage:
              options.forecastHorizonHours === undefined
                ? request.range
                : { forecastHorizonHours: options.forecastHorizonHours },
            required: request.required.map(descriptorKey).sort(),
            freshnessBasis: request.freshnessBasis ?? 'model-run',
            maxLocationDistanceM: request.maxLocationDistanceM,
            maxTimeStepSeconds: request.maxTimeStepSeconds,
          }),
        );
        const hash = new Uint8Array(
          await crypto.subtle.digest('SHA-256', encoded),
        );
        return `weather:v3:${Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
      }),
    );
    const found = await Promise.all(
      request.locations.map(
        async (location, index): Promise<LocationForecastResult | null> => {
          const key = keys[index];
          if (!key || signal.aborted) return null;
          try {
            const text = await cache.get(key);
            if (!text) return null;
            const result = readSnapshot(JSON.parse(text));
            if (!result) return null;
            if (
              !isFreshForecast(result, request, now, ttl) ||
              JSON.stringify(result.provenance.source) !==
                JSON.stringify(provider.source) ||
              result.location.requested.coordinate.latitude !==
                location.coordinate.latitude ||
              result.location.requested.coordinate.longitude !==
                location.coordinate.longitude
            )
              return null;
            return {
              ...result,
              location: { ...result.location, requested: location },
              series: result.series.map((s) => ({
                ...s,
                ...(s.evidence
                  ? {
                      evidence: s.evidence.map((e) => ({
                        ...e,
                        location: { ...e.location, requested: location },
                      })),
                    }
                  : {}),
              })),
            };
          } catch {
            return null;
          }
        },
      ),
    );
    found.forEach((result) => {
      options.onRead?.(result !== null);
    });
    const missing = request.locations.filter((_, index) => !found[index]);
    const fetched = missing.length
      ? await provider.getForecast({ ...request, locations: missing }, signal)
      : [];
    const byId = new Map(
      fetched.map((result) => [
        result.status === 'unavailable'
          ? result.requested.id
          : result.location.requested.id,
        result,
      ]),
    );
    const results = request.locations.map(
      (location, index) => found[index] ?? byId.get(location.id),
    );
    await Promise.all(
      results.map(async (result, index) => {
        const key = keys[index];
        if (!result || found[index] || !key) return;
        if (result.status === 'unavailable') return;
        try {
          const snapshot = snapshotForCache(result);
          if (!snapshot) return;
          await cache.put(
            key,
            JSON.stringify(snapshot),
            Math.max(ttl, options.retentionSeconds ?? ttl),
          );
        } catch {
          /* Forecasts remain usable if the cache is unavailable. */
        }
      }),
    );
    // The provider contract guarantees one result per location; preserve a failure if broken.
    const parse = forecastTimeParser();
    return results.map((result, index) =>
      result
        ? options.forecastHorizonHours === undefined
          ? result
          : forRequestedRange(result, originalRequest, parse)
        : {
            status: 'unavailable',
            requested: request.locations[index] as NonNullable<
              (typeof request.locations)[number]
            >,
            source: provider.source,
            issues: [
              {
                code: 'missing-data',
                message: 'No forecast result was returned.',
              },
            ],
          },
    );
  },
});
