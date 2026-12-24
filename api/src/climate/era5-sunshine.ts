import type { Coordinate } from '../weather/contracts.ts';
import grid from './era5-sunshine.json' with { type: 'json' };
import type { compileSeasonalNormal } from './seasonal.ts';

const { version, attribution, source, licence } = grid;
export const era5Source = { version, attribution, source, licence };

// Grid rows run north to south. Each longitude run stores 12 monthly
// fractions per point, aligned on 16-character base64 boundaries.
const monthlyAt = (row: number, column: number) => {
  const runs = grid.rows[row];
  if (!runs) return null;
  for (const { x, data } of runs) {
    const offset = (column - x) * 16;
    if (offset < 0) break;
    if (offset + 16 > data.length) continue;
    const bytes = atob(data.slice(offset, offset + 16));
    return Array.from(bytes, (byte) => byte.charCodeAt(0) / 250);
  }
  return null;
};

/** Only used beyond WMO coverage. Require every contributing grid point
 * so missing islands and polar gaps cannot be mistaken for cloudy weather. */
export const era5SunshineAt = (
  { latitude, longitude }: Coordinate,
  normalForDate: ReturnType<typeof compileSeasonalNormal>,
) => {
  if (Math.abs(latitude) > 66) return null;
  const x = ((longitude + 360) % 360) * 4;
  const y = (90 - latitude) * 4;
  const left = Math.floor(x);
  const top = Math.floor(y);
  let value = 0;
  for (let j = top; j <= top + 1; j++) {
    for (let i = left; i <= left + 1; i++) {
      const weight = (1 - Math.abs(j - y)) * (1 - Math.abs(i - x));
      if (!weight) continue;
      const monthly = monthlyAt(j, i % 1440);
      if (!monthly) return null;
      const fraction = normalForDate(monthly);
      if (fraction === null) return null;
      value += weight * fraction;
    }
  }
  return value;
};
