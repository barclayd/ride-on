import { SaxesParser } from 'saxes';
import { AppError } from '../errors.ts';
import { isValidLatLon } from '../geo.ts';
import { sampleGpx } from '../worker/wasm.ts';
import type { Route } from './model.ts';

type Samples = Pick<Route, 'distanceM' | 'ascentM' | 'geometry'> & {
  duplicates: boolean;
  weather: Float64Array;
  legs: Float64Array;
};
const fail = (message: string): never => {
  throw new AppError(422, 'INVALID_GPX', message);
};
const number = (value: string | undefined): number => {
  if (
    !value?.trim() ||
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
  )
    return NaN;
  return Number(value);
};
/** GPX 1.0/1.1 track or route. Disconnected segments are explicitly rejected. */
export const importGpx = async (
  xml: string,
  nameOverride?: string,
  createdAt = new Date().toISOString(),
): Promise<Route> => {
  const bytes = new TextEncoder().encode(xml);
  if (bytes.length > 5_000_000)
    throw new AppError(
      413,
      'UPLOAD_TOO_LARGE',
      'GPX uploads are limited to 5 MB.',
    );
  const parser = new SaxesParser({ xmlns: true });
  const stack: { path: string; text: string }[] = [];
  // Flat records cross the Wasm boundary together. Grow only for compact
  // files where the XML size underestimates the point count.
  let records = new Float64Array(
    4 * Math.min(50_000, Math.ceil(xml.length / 50)),
  );
  let offset = -1;
  let segmentStart = false;
  const warnings = new Set<string>();
  let namespace = '';
  let routes = 0;
  let tracks = 0;
  let pointCount = 0;
  let embeddedName = '';
  parser.on('doctype', () => fail('DTD declarations are not supported.'));
  parser.on('opentag', (tag) => {
    if (stack.length > 32) fail('GPX nesting is too deep.');
    if (!stack.length) {
      if (
        tag.local !== 'gpx' ||
        ![
          '',
          'http://www.topografix.com/GPX/1/0',
          'http://www.topografix.com/GPX/1/1',
        ].includes(tag.uri)
      )
        fail('Expected a GPX document.');
      namespace = tag.uri;
      if (!namespace) warnings.add('GPX_NAMESPACE_MISSING');
      if (!['1.0', '1.1'].includes(tag.attributes.version?.value ?? ''))
        fail('Only GPX 1.0 and 1.1 are supported.');
    }
    const name = tag.uri === namespace ? tag.local : '#extension';
    const parent = stack.at(-1);
    const path = parent ? `${parent.path}/${name}` : name;
    stack.push({ path, text: '' });
    if (path === 'gpx/trk') tracks++;
    if (path === 'gpx/rte') routes++;
    if (path === 'gpx/rte' || path === 'gpx/trk/trkseg') segmentStart = true;
    if (path === 'gpx/trk/trkseg/trkpt' || path === 'gpx/rte/rtept') {
      const latitude = number(tag.attributes.lat?.value);
      const longitude = number(tag.attributes.lon?.value);
      if (!isValidLatLon([latitude, longitude]))
        fail('A route point has invalid coordinates.');
      if (++pointCount > 50_000)
        fail('A route may contain at most 50,000 points.');
      offset = (pointCount - 1) * 4;
      if (offset === records.length) {
        const bigger = new Float64Array(Math.min(200_000, records.length * 2));
        bigger.set(records);
        records = bigger;
      }
      records[offset] = latitude;
      records[offset + 1] = longitude;
      records[offset + 2] = NaN;
      records[offset + 3] = segmentStart ? 1 : 0;
      segmentStart = false;
    }
  });
  const text = (value: string) => {
    const top = stack.at(-1);
    if (top) top.text = (top.text + value).slice(0, 1000);
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    const current = stack.pop();
    if (!current) return;
    const { path, text: value } = current;
    if (['gpx/trk/name', 'gpx/rte/name'].includes(path) && !embeddedName)
      embeddedName = value.trim();
    if (
      ['gpx/trk/trkseg/trkpt/ele', 'gpx/rte/rtept/ele'].includes(path) &&
      offset >= 0
    ) {
      const elevation = number(value);
      if (Number.isFinite(elevation)) records[offset + 2] = elevation;
      else warnings.add('INVALID_ELEVATION_IGNORED');
    }
    if (['gpx/trk/trkseg/trkpt', 'gpx/rte/rtept'].includes(path)) offset = -1;
  });
  try {
    parser.write(xml).close();
  } catch (error) {
    if (error instanceof AppError) throw error;
    fail('The GPX XML is malformed.');
  }
  if (tracks + routes !== 1) fail('Upload one track or route per file.');
  let samples: Samples;
  try {
    samples = sampleGpx(records.subarray(0, pointCount * 4));
  } catch (error) {
    if (typeof error === 'string') return fail(error);
    throw error;
  }
  if (samples.duplicates) warnings.add('DUPLICATE_POINTS_REMOVED');
  warnings.add(
    samples.ascentM === null
      ? 'MISSING_ELEVATION'
      : 'ASCENT_IS_FILTERED_ESTIMATE',
  );
  const id = crypto.randomUUID();
  const weatherLocations: Route['weatherLocations'] = [];
  const sites = samples.weather;
  for (let i = 0; i < sites.length; i += 3) {
    weatherLocations.push({
      id: `${id}:${i / 3}`,
      distanceM: sites[i] as number,
      coordinate: {
        latitude: sites[i + 1] as number,
        longitude: sites[i + 2] as number,
      },
    });
  }
  const legs: Route['legs'] = [];
  const rows = samples.legs;
  for (let i = 0; i < rows.length; i += 6) {
    const location = weatherLocations[rows[i + 5] as number];
    if (!location) return fail('Route geometry could not be sampled.');
    legs.push({
      fromM: rows[i] as number,
      toM: rows[i + 1] as number,
      coordinate: {
        latitude: rows[i + 2] as number,
        longitude: rows[i + 3] as number,
      },
      bearingDegrees: rows[i + 4] as number,
      weatherLocationId: location.id,
    });
  }
  const name = (nameOverride?.trim() || embeddedName || 'Imported route')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Strip control characters from user-facing names.
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 160);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return {
    schemaVersion: 1,
    geometry: samples.geometry,
    id,
    name: name || 'Imported route',
    createdAt,
    sourceHash: Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
    distanceM: samples.distanceM,
    ascentM: samples.ascentM,
    originalPointCount: pointCount,
    warnings: [...warnings],
    legs,
    weatherLocations,
  };
};
