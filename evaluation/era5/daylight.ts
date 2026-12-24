// Match the WMO denominator exactly on the 0.25° ERA5 latitude axis.
import { daylightHours } from '../../api/scripts/sunshine-daylight.ts';

const hours = Array.from({ length: 721 }, (_, row) =>
  daylightHours(90 - row / 4),
);
console.log(JSON.stringify(hours));
