/** Offline maintenance only. Run with bun scripts/import-sunshine-climate.ts.
 * Pin the composite so new station data cannot change scores unnoticed. */
import { createHash } from 'node:crypto';
import { getTimes } from 'suncalc';
import { z } from 'zod';

const source =
  'https://www.ncei.noaa.gov/data/oceans/archive/arc0216/0253808/6.6/data/0-data/data-composite-primary-parameters-min24/wmo_normals_9120_TSUN_min24.csv';
const sha256 =
  'a63202edd52f31add2e2c26abcadc53ca17715312081529b9eda5fca07c14c36';
const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
if (!response.ok)
  throw new Error(`Sunshine download failed (${response.status})`);
const csv = await response.arrayBuffer();
if (createHash('sha256').update(new Uint8Array(csv)).digest('hex') !== sha256)
  throw new Error('Review and version the changed sunshine dataset first.');

// Use the station's mean available daylight in each month, including leap days.
// Calculate once at import time. Longitude only determines the local solar date.
const daylightHours = (latitude: number) => {
  const hours = Array<number>(12).fill(0);
  const date = new Date(Date.UTC(1991, 0, 1, 12));
  while (date.getUTCFullYear() <= 2020) {
    const { sunrise, sunset, alwaysUp } = getTimes(date, latitude, 0, 0, 0);
    const duration = alwaysUp
      ? 24
      : sunrise && sunset
        ? (sunset.getTime() - sunrise.getTime()) / 3_600_000
        : 0;
    const month = date.getUTCMonth();
    hours[month] = (hours[month] ?? 0) + duration / 30;
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return hours;
};

const stations = [];
// This pinned composite has 22 unquoted columns. Missing months use -99.9.
for (const row of new TextDecoder()
  .decode(csv)
  .trim()
  .split(/\r?\n/)
  .slice(1)) {
  const fields = row.split(',').map((field) => field.trim());
  if (fields.length !== 22 || fields[0] !== '008')
    throw new Error('Unexpected WMO composite format.');
  const latitude = z.coerce.number().min(-90).max(90).parse(fields[4]);
  const longitude = z.coerce.number().min(-180).max(180).parse(fields[5]);
  const sunshine = fields.slice(9, 21).map(Number);
  if (sunshine.some((v) => !Number.isFinite(v) || v < 0)) continue;
  const daylight = daylightHours(latitude);
  const monthly = sunshine.map((hours, i) => hours / (daylight[i] ?? 0));
  // Exclude incomplete or impossible annual cycles, including polar night.
  if (monthly.some((v) => !Number.isFinite(v) || v > 1)) continue;
  stations.push({
    latitude,
    longitude,
    monthly: monthly.map((v) => Number(v.toFixed(4))),
  });
}
const data = {
  version: 'wmo-1991-2020-tsun-min24-6.6',
  source,
  sha256,
  attribution:
    'WMO Member Nations (2023). WMO Climatological Standard Normals for 1991–2020 (NCEI Accession 0253808). TSUN min24, NOAA National Centers for Environmental Information. https://doi.org/10.25921/800j-vn07',
  stations,
};
await Bun.write(
  new URL('../src/climate/sunshine.json', import.meta.url),
  JSON.stringify(data),
);
console.log(`Imported ${stations.length} sunshine stations.`);
