import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { getTimes } from '../../api/node_modules/suncalc/index.js';
import { climateCellAt } from '../../api/src/climate/seasonal.ts';
import {
  ALGORITHM_VERSION,
  recommendRides,
  requiredWeatherFor,
} from '../../api/src/recommendations/engine.ts';
import {
  mergeSettings,
  settingsSchema,
} from '../../api/src/recommendations/input.ts';
import { mergeDays } from '../../api/src/recommendations/multi-day.ts';
import { importGpx } from '../../api/src/routes/gpx.ts';
import { normaliseAppleWeather } from '../../api/src/weather/apple-weather.ts';
import {
  descriptorKey,
  precipitationTypeDescriptor,
  weatherDescriptors,
} from '../../api/src/weather/descriptors.ts';
import {
  APPLE_NOW,
  appleWeatherFixture,
} from '../../api/test/fixtures/apple-weather.ts';
import { oracle } from './oracle.ts';

assert.equal(ALGORITHM_VERSION, 'comfort-v0.23');
const hour = 3600000;
const now = Date.parse(APPLE_NOW);
const settings = settingsSchema.parse(
  mergeSettings({
    weather: { mode: 'strict', providerId: 'apple-weather' },
    preferences: {
      climbing: { preference: 'flatter' },
      distance: { minKm: 80, maxKm: 120 },
      temperature: { coldSensitivity: 'high' },
      wind: { preferTailwind: true, prioritiseTailwindOpportunities: true },
      weights: { clearSkies: 0.1, sunshine: 0.25 },
      minimumStandards: { maximumGustKph: 30 },
    },
  }),
);
const input = {
  ...settings,
  routeIds: [],
  riding: { ...settings.riding, window: 'daylight' as const },
  date: '2026-10-10',
};
const required = requiredWeatherFor(input);
const dates = ['10', '11', '12', '13', '14'].map((d) => `2026-10-${d}`);
const routes = await Promise.all(
  Array.from({ length: 12 }, async (_, r) => {
    const points = Array.from(
      { length: 201 },
      (_, p) =>
        `<trkpt lat="${51.2 + p * 0.0045}" lon="${-1 + r * 0.005}"><ele>${50 + (10 + r) * Math.sin(p / 10)}</ele></trkpt>`,
    ).join('');
    const route = await importGpx(
      `<gpx version="1.1"><trk><name>Synthetic ${r}</name><trkseg>${points}</trkseg></trk></gpx>`,
    );
    return { ...route, id: `route-${String(r).padStart(2, '0')}` };
  }),
);
const coord = ({
  latitude,
  longitude,
}: {
  latitude: number;
  longitude: number;
}) => [latitude, longitude] as const;
for (const [key, nRoutes, nDays] of [
  ['small', 3, 1],
  ['large', 12, 5],
] as const) {
  const days = dates.slice(0, nDays);
  // All dates are in British Summer Time.
  const midnight = days.map((d) => Date.parse(`${d}T00:00:00+01:00`));
  const start = midnight[0];
  assert.ok(start);
  const hours = nDays * 24 + 1;
  const selected = routes.slice(0, nRoutes);
  const locations = selected.flatMap((r) => r.weatherLocations);
  const forecasts = locations.map((site, index) => {
    const raw = appleWeatherFixture({
      ...site.coordinate,
      start: new Date(start).toISOString(),
      hours,
    });
    for (const [i, h] of raw.forecastHourly.hours.entries()) {
      const n = (i + index * 7 + Math.floor(i / 24) * 5) % 29;
      h.temperature = 8 + n;
      h.temperatureApparent = 6 + n;
      h.windSpeed = 3 + ((n * 7) % 22);
      h.windGust = h.windSpeed + 8;
      h.windDirection = (n * 14.71 + 1.23) % 360;
      h.conditionCode =
        n < 3 ? 'Rain' : n < 10 ? 'Cloudy' : n < 17 ? 'PartlyCloudy' : 'Clear';
      h.precipitationAmount = n < 3 ? 1 : 0;
      h.precipitationChance = n < 3 ? 0.7 : 0.04;
      h.cloudCover = n / 29;
    }
    const f = normaliseAppleWeather(
      raw,
      site,
      {
        locations,
        required,
        range: {
          start: new Date(start).toISOString(),
          end: new Date(start + hours * hour).toISOString(),
        },
        maxLocationDistanceM: 10000,
        maxAgeSeconds: 7200,
        maxTimeStepSeconds: 3600,
        freshnessBasis: 'retrieval-time',
      },
      APPLE_NOW,
    );
    if (
      f.status === 'unavailable' ||
      f.issues.some((i) => i.code !== 'unknown-model-run')
    )
      throw Error(JSON.stringify(f.issues));
    return f;
  });
  const sites = forecasts.map((f) => {
    const columns = [
      ...required,
      weatherDescriptors.feelsLikeTemperature,
      precipitationTypeDescriptor,
    ].map((d) => {
      const series = f.series.find(
        (s) => descriptorKey(s.descriptor) === descriptorKey(d),
      );
      assert.ok(series);
      return series.samples;
    });
    return {
      coordinate: coord(f.location.coordinate),
      sun: midnight.map((t) => {
        const sun = getTimes(
          new Date(t + 12 * hour),
          ...coord(f.location.coordinate),
          0,
          1,
        );
        assert.ok(sun.sunrise && sun.sunset);
        return [sun.sunrise.getTime(), sun.sunset.getTime()];
      }),
      hours: Array.from({ length: hours }, (_, i) =>
        columns.map((c) => {
          const sample = c[i];
          assert.ok(sample);
          assert.equal(Date.parse(sample.validAt), start + i * hour);
          return sample.value;
        }),
      ),
    };
  });
  const data = {
    now,
    midnight,
    sites,
    speed: input.riding.averageSpeedKph,
    step: input.riding.departureStepMinutes * 60000,
    weights: [
      input.preferences.weights.temperature,
      input.preferences.weights.wind,
      input.preferences.weights.dryness,
      input.preferences.weights.clearSkies,
      input.preferences.weights.sunshine,
    ],
    gust_limit: input.preferences.minimumStandards.maximumGustKph,
    routes: selected.map((r) => ({
      id: r.id,
      distance: r.distanceM,
      ascent: r.ascentM,
      legs: r.legs.map((l) => {
        const cell = climateCellAt(l.coordinate);
        assert.ok(cell);
        return {
          from: l.fromM,
          to: l.toM,
          bearing: l.bearingDegrees,
          site: locations.findIndex((s) => s.id === l.weatherLocationId),
          coordinate: coord(l.coordinate),
          low: cell.minimumC[9],
          high: cell.maximumC[9],
        };
      }),
      sites: r.weatherLocations.map((s) => locations.indexOf(s)),
    })),
  };
  writeFileSync(`target/${key}.json`, JSON.stringify(data));
  const daily = days.map((date) =>
    recommendRides(
      selected,
      { ...input, date, routeIds: selected.map((r) => r.id) },
      forecasts,
      now,
      10000,
      1000,
    ),
  );
  const ranked = mergeDays(daily, true);
  assert.equal(ranked.rankings.length, nRoutes);
  console.log(
    key,
    ranked.rankings.reduce((s, r) => s + r.departuresAssessed, 0),
    'departures',
  );
  writeFileSync(
    `target/${key}-oracle.json`,
    JSON.stringify(oracle(daily, ranked)),
  );
}
