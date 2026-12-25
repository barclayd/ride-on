import { AppError } from '../errors.ts';
import { decodeGeometry } from '../rides/geometry.ts';
import type { Route } from './model.ts';

const xml = (text: string) =>
  text.replace(
    /[<>&'"]/g,
    (c) =>
      ({
        '<': '&lt;',
        '>': '&gt;',
        '&': '&amp;',
        "'": '&apos;',
        '"': '&quot;',
      })[c] ?? c,
  );

/** A saved route's track as a GPX file. The stored line is simplified and has no heights. */
export const routeGpx = ({ name, geometry }: Route) => {
  if (!geometry)
    throw new AppError(
      404,
      'GEOMETRY_UNAVAILABLE',
      'This route has no stored track to export.',
    );
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Ride On" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${xml(name)}</name><trkseg>
${decodeGeometry(geometry)
  .map((p) => `<trkpt lat="${p.latitude}" lon="${p.longitude}"/>`)
  .join('\n')}
</trkseg></trk>
</gpx>
`;
};

/** The header that names the file after the route (RFC 6266), with a plain name for old clients. */
export const gpxDisposition = (name: string) =>
  `attachment; filename="route.gpx"; filename*=UTF-8''${encodeURIComponent(
    `${name.toWellFormed()}.gpx`,
  ).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )}`;
