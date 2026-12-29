import { appleWeatherFixture } from '../../api/test/fixtures/apple-weather.ts';
export const modes = ['current', 'packed', 'wasm'];
export const orders = [
  [0, 1, 2],
  [2, 1, 0],
  [1, 2, 0],
  [0, 2, 1],
  [2, 0, 1],
  [1, 0, 2],
];
export function weather(params, varied) {
  const latitude = Number(params.latitude),
    longitude = Number(params.longitude);
  const d = appleWeatherFixture({
    latitude,
    longitude,
    start: '2026-10-09T11:00:00Z',
    hours: 240,
  });
  if (varied) {
    const offset = Math.round(latitude * 1000) + Math.round(longitude * 1000);
    for (const [i, h] of d.forecastHourly.hours.entries()) {
      const n = (i + offset) % 24;
      h.temperature = 8 + n;
      h.temperatureApparent = 6 + n;
      h.windSpeed = 1 + ((n * 7) % 23);
      h.windGust = h.windSpeed + 8;
      h.windDirection = n * 15;
      h.conditionCode = n < 3 ? 'Rain' : n < 10 ? 'Cloudy' : 'Clear';
      h.precipitationAmount = n < 3 ? 1 : 0;
      h.precipitationChance = n < 3 ? 0.7 : 0.04;
      h.cloudCover = n / 24;
    }
  }
  return d;
}

export function gpx(r, varied) {
  const points = Array.from(
    { length: 201 },
    (_, p) =>
      `<trkpt lat="${51.2 + p * 0.0045}" lon="${-1 + r * 0.005 + (varied ? 0.014 * Math.sin(p / 5 + r) : 0)}"><ele>${50 + 10 * Math.sin(p / 10)}</ele></trkpt>`,
  ).join('');
  return `<gpx version="1.1"><trk><name>Synthetic ${r}</name><trkseg>${points}</trkseg></trk></gpx>`;
}
export function request(ids, varied, routes, dense) {
  return {
    routeIds: ids.slice(0, routes),
    ...(routes === 3
      ? { date: '2026-10-10' }
      : { days: { kind: 'range', start: '2026-10-10', end: '2026-10-14' } }),
    ...(dense
      ? { displayOnly: true, riding: { departureStepMinutes: 15 } }
      : {}),
    preferences: {
      climbing: { preference: 'flatter' },
      distance: { minKm: 80, maxKm: 120 },
      ...(varied
        ? {
            wind: {
              preferTailwind: true,
              prioritiseTailwindOpportunities: true,
            },
            weights: { clearSkies: 0.1, sunshine: 0.25 },
            temperature: { coldSensitivity: 'high' },
            minimumStandards: { maximumGustKph: 30 },
          }
        : {}),
    },
  };
}
