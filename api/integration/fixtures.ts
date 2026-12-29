import { HttpResponse, type HttpResponseResolver, http } from 'msw/http';
import { bpfFixture, bpfSites } from '../test/fixtures/bpf.ts';
import { globalSpotFixture } from '../test/fixtures/global-spot.ts';
import { FIXED_NOW } from './harness.ts';

// Kept independent of the adapter's constants so an accidental endpoint change fails.
export const MET_OFFICE_HOURLY =
  'https://data.hub.api.metoffice.gov.uk/sitespecific/v0/point/hourly';
export const routeGpx = (name: string, longitude = -1, southbound = false) => {
  const latitudes = Array.from({ length: 13 }, (_, i) => 51.2 + i * 0.03);
  if (southbound) latitudes.reverse();
  return `<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>${latitudes.map((lat) => `<trkpt lat="${lat}" lon="${longitude}"/>`).join('')}</trkseg></trk></gpx>`;
};

type Values = ReturnType<
  typeof globalSpotFixture
>['features'][number]['properties']['timeSeries'][number];
export const hourlyForecast = (
  request: Pick<Request, 'url'>,
  options: {
    values?: (hour: number) => Partial<Omit<Values, 'time'>>;
    firstHour?: number;
    lastHour?: number;
    modelRunDate?: string;
    offsetLatitude?: number;
  } = {},
) => {
  const url = new URL(request.url);
  const latitude = Number(url.searchParams.get('latitude'));
  const longitude = Number(url.searchParams.get('longitude'));
  const first = options.firstHour ?? 0;
  const last = options.lastHour ?? 23;
  return {
    type: 'FeatureCollection',
    parameters: globalSpotFixture().parameters,
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [
            longitude,
            latitude + (options.offsetLatitude ?? 0),
            50,
          ],
        },
        properties: {
          modelRunDate: options.modelRunDate ?? FIXED_NOW,
          timeSeries: Array.from({ length: last - first + 1 }, (_, index) => {
            const hour = first + index;
            return {
              time: new Date(Date.UTC(2026, 9, 10, hour))
                .toISOString()
                .replace('.000Z', 'Z'),
              significantWeatherCode: 3,
              screenTemperature: 18,
              feelsLikeTemperature: 17,
              windSpeed10m: 3,
              windDirectionFrom10m: 180,
              max10mWindGust: 4,
              totalPrecipAmount: 0,
              precipitationRate: 0,
              probOfPrecipitation: 0,
              ...options.values?.(hour),
            };
          }),
        },
      },
    ],
  };
};
export const metOffice = (
  resolver: HttpResponseResolver = ({ request }) =>
    HttpResponse.json(hourlyForecast(request)),
) => http.get(MET_OFFICE_HOURLY, resolver);

export const blendedForecast = () =>
  http.get(
    'https://data.hub.api.metoffice.gov.uk/mo-blended-prob-forecast-feature-svc/2.0.0/collections/*',
    ({ request }) => {
      const site = new URL(request.url).pathname.split('/locations/')[1];
      if (!site)
        return HttpResponse.json(
          bpfSites(
            Array.from({ length: 13 }, (_, i) => ({
              latitude: 51.2 + i * 0.03,
              longitude: -1,
            })),
          ),
        );
      const [, latitude, longitude] = decodeURIComponent(site).split(':');
      return HttpResponse.json(
        bpfFixture({
          latitude: Number(latitude),
          longitude: Number(longitude),
          probabilities: request.url.includes('uk-spot-probabilities'),
        }),
      );
    },
  );
