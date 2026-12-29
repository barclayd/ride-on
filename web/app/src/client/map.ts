import type { WindEffect } from '@ride-on/core/types';
import type { Feature, FeatureCollection } from 'geojson';
import type {
  ExpressionSpecification,
  FilterSpecification,
  GeoJSONSource,
  Map as MapLibreMap,
  StyleSpecification,
} from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import type { Line } from '../geometry.ts';
import { board } from './board.ts';
import type { Library } from './library.ts';
import { measure, nearest, pointAt, windPieces } from './line.ts';
import { spot } from './profile.ts';
import { HUES, UNSCORED } from './slots.ts';

type Bounds = [[number, number], [number, number]];
const gb: Bounds = [
  [-10.7, 48.8],
  [3.9, 61.9],
];
// Signed out, the map rests on London's cycle network.
const london = { center: [-0.12, 51.5] as [number, number], zoom: 11 };
// Route lines go under the minor road labels, as in the prototype (design/up/map/live.js).
const before = 'roads_labels_minor';
// The panel and day strip cover the map's edges (PAD in design/gen/proto-logic.js).
const padding = () =>
  matchMedia('(max-width: 767px)').matches
    ? { top: 112, right: 28, bottom: 596, left: 28 }
    : { top: 72, right: 40, bottom: 140, left: 416 };

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };

// Paint comes from feature state, never a data rewrite: c is the route's colour and on says it has one
// (it's shortlisted, or ticked in Edit Library).
const state = (
  key: string,
  fallback: boolean | string,
): ExpressionSpecification => ['coalesce', ['feature-state', key], fallback];
const on = state('on', false);
const colour: ExpressionSpecification = ['to-color', state('c', UNSCORED)];
const width: ExpressionSpecification = ['case', on, 4, 2];
const casing: ExpressionSpecification = ['case', on, 7, 0];
// sel is the open route and dim is every other one while it's open.
const sel = state('sel', false);
const opacity: ExpressionSpecification = ['case', state('dim', false), 0.35, 1];
// The light theme's colours, as the map has no dark one.
const WIND: Record<WindEffect, string> = {
  tailwind: '#248a3d',
  crosswind: '#e8a100',
  headwind: '#c93400',
  light: '#8e8e93',
};
const INK = '#1c1c1e';
const TICKED = '#d70015';
const round = { 'line-join': 'round', 'line-cap': 'round' } as const;
const only = (ids: string[]): FilterSpecification => [
  'in',
  ['get', 'id'],
  ['literal', ids],
];

/** The box around `lines`, or null when there's nothing to fit. */
const around = (lines: Iterable<Line>): Bounds | null => {
  let [w, s, e, n] = [180, 90, -180, -90];
  for (const line of lines)
    for (const [lon, lat] of line) {
      w = Math.min(w, lon);
      s = Math.min(s, lat);
      e = Math.max(e, lon);
      n = Math.max(n, lat);
    }
  return w <= e
    ? [
        [w, s],
        [e, n],
      ]
    : null;
};

const inGb = (line: Line) =>
  line.every(
    ([lon, lat]) =>
      lon >= gb[0][0] && lon <= gb[1][0] && lat >= gb[0][1] && lat <= gb[1][1],
  );

/**
 * SPEC §4: a bare URL fits the selected route, or else the library. Routes outside GB are left out, as
 * the map can't reach them. With no routes left it rests on GB (§7.6).
 */
const camera = (library: Library | null) => {
  const lines = library?.lines ?? new Map<string, Line>();
  const selected = location.pathname.match(/^\/routes\/([^/]+)/)?.[1];
  const line = selected && lines.get(selected);
  return around((line ? [line] : [...lines.values()]).filter(inGb)) ?? gb;
};

/** SPEC §5.1: OpenStreetMap's credit. It goes after five seconds, or the first time the rider moves the map. */
const credit = (map: MapLibreMap) => {
  const link = document.createElement('a');
  link.className = 'osm';
  link.href = 'https://www.openstreetmap.org/copyright';
  link.target = '_blank';
  link.rel = 'noreferrer';
  link.textContent = '© OpenStreetMap';
  map.once('load', () => map.getContainer().appendChild(link));
  const leave = ({ originalEvent }: { originalEvent?: unknown }) => {
    if (!originalEvent) return;
    link.classList.add('gone');
    map.off('movestart', leave);
  };
  map.on('movestart', leave);
};

/** `backdrop`: a map behind a card, such as sign-in's. It has no routes, stays still and keeps its camera out of the URL. */
export async function mount(
  container: HTMLElement,
  signal: AbortSignal,
  backdrop?: 'london' | 'gb',
) {
  const { origin } = location;
  // A camera in the hash wins. A bare URL waits for the last visit, so the first frame already fits it.
  const bare = location.hash.length < 2;
  const [maplibre, style] = await Promise.all([
    import(`${origin}/vendor/maplibre-gl/maplibre-gl.mjs`) as Promise<
      typeof import('maplibre-gl')
    >,
    // ponytail: SharedUI's copy of the style until maps/style publishes to maps.ride-on.cc (SPEC §12.3).
    fetch('/map/style.json', { signal }).then(
      (r) => r.json() as Promise<StyleSpecification>,
    ),
    backdrop ? null : board.load(),
  ]);
  if (signal.aborted) return;
  maplibre.addProtocol('pmtiles', new Protocol().tile);
  style.sprite = `${origin}/map/sprite`;
  style.glyphs = `${origin}/map/glyphs/{fontstack}/{range}.pbf`;
  const hadLines = !!board.library?.lines.size;
  const fit = { padding: padding(), maxZoom: 14 };
  const map = new maplibre.Map({
    container,
    style,
    ...(backdrop
      ? {
          ...(backdrop === 'gb'
            ? { bounds: gb, fitBoundsOptions: fit }
            : london),
          interactive: false,
        }
      : { bounds: camera(board.library), fitBoundsOptions: fit, hash: true }),
    maxBounds: gb,
    // Signed in, About holds the full credits, so the map shows the one below.
    attributionControl: backdrop ? { compact: true } : false,
    // Workers assets 307 any path with an @, so the 2x sprite is served without one.
    transformRequest: (url) => ({
      url: url.replace(/\/sprite(@2x)?\.(json|png)$/, '/sprite2x.$2'),
    }),
  });
  // The card or the panel covers the map's edge, so London or GB centres in what's left.
  if (backdrop || (bare && !hadLines)) map.setPadding(padding());
  if (!backdrop) credit(map);
  signal.addEventListener('abort', () => map.remove());
  await map.once('load');
  if (backdrop || signal.aborted) return;
  addRoutes(maplibre, map, signal);
  if (!bare || hadLines) return;
  // The first routes to arrive bring the camera to them, unless the rider has moved it already.
  let moved = false;
  map.on('movestart', ({ originalEvent }: { originalEvent?: unknown }) => {
    if (originalEvent) moved = true;
  });
  // Resting on GB isn't a camera to come back to: a reload should fit the routes saved since.
  const rest = () => {
    if (!moved)
      history.replaceState(
        history.state,
        '',
        location.pathname + location.search,
      );
  };
  map.on('idle', rest);
  const arrive = () => {
    if (!board.library?.lines.size) return;
    board.removeEventListener('library', arrive);
    map.off('idle', rest);
    if (!moved) fly(map);
  };
  board.addEventListener('library', arrive, { signal });
  arrive();
}

const fly = (map: MapLibreMap) => {
  const from = {
    center: map.getCenter(),
    zoom: map.getZoom(),
    padding: map.getPadding(),
  };
  // Resting on GB pads the map itself, which MapLibre would add to the fit's own padding.
  map.setPadding(NONE);
  const to = map.cameraForBounds(camera(board.library), {
    padding: padding(),
    maxZoom: 14,
  });
  map.jumpTo(from);
  map.flyTo({ ...to, padding: NONE, duration: 700 });
};

/** Every route as one feature, coloured ones last so they draw over the grey ones and win a hover. */
const collection = (
  lines: Map<string, Line>,
  colours: Map<string, string | undefined>,
): FeatureCollection => ({
  type: 'FeatureCollection',
  features: [...lines.keys()]
    .sort((a, b) => Number(colours.has(a)) - Number(colours.has(b)))
    .map((id) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: lines.get(id) ?? [] },
      properties: { id },
    })),
});

const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
const dot = (
  coordinates: [number, number],
  properties: { r: number; c: string | undefined; stroke: string },
): Feature => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates },
  properties,
});

/** Every library route in one source: shortlisted ones in their identity colour, the rest thin and grey. */
function addRoutes(
  maplibre: typeof import('maplibre-gl'),
  map: MapLibreMap,
  signal: AbortSignal,
) {
  // Read afresh each time: the API's library takes the place of the last visit's.
  const lines = () => board.library?.lines ?? new Map<string, Line>();
  const editing = () => board.page === 'library';
  const colours = (): Map<string, string | undefined> =>
    new Map(
      editing()
        ? [...board.ticked].map((id) => [id, TICKED])
        : [...board.slots].map(([id, slot]) => [id, HUES[slot]]),
    );
  map.addSource('routes', {
    type: 'geojson',
    promoteId: 'id',
    data: collection(lines(), colours()),
  });
  const line = { type: 'line', source: 'routes', layout: round } as const;
  // routes-hit is 22px and invisible, so thin lines are easy to hover.
  map.addLayer(
    {
      ...line,
      id: 'routes-hit',
      paint: { 'line-color': '#000', 'line-width': 22, 'line-opacity': 0 },
    },
    before,
  );
  map.addLayer(
    {
      ...line,
      id: 'routes-casing',
      paint: {
        'line-color': '#fff',
        'line-width': casing,
        'line-opacity': opacity,
      },
    },
    before,
  );
  map.addLayer(
    {
      ...line,
      id: 'routes-line',
      paint: {
        'line-color': colour,
        'line-width': width,
        'line-opacity': opacity,
      },
    },
    before,
  );
  // The hovered route again, on top and 2px wider, and the open one wider still.
  map.addLayer(
    {
      ...line,
      id: 'top-casing',
      filter: only([]),
      paint: {
        'line-color': '#fff',
        'line-width': ['case', sel, 9, on, ['+', casing, 2], 0],
      },
    },
    before,
  );
  map.addLayer(
    {
      ...line,
      id: 'top-line',
      filter: only([]),
      paint: {
        'line-color': colour,
        'line-width': ['case', sel, 6, ['+', width, 2]],
      },
    },
    before,
  );
  // The open route again in its wind's colours. A road ridden both ways shows the return beside it.
  map.addSource('wind', { type: 'geojson', data: empty });
  const offset: ExpressionSpecification = ['case', ['get', 'back'], 6, 0];
  map.addLayer(
    {
      id: 'wind-casing',
      type: 'line',
      source: 'wind',
      layout: round,
      paint: { 'line-color': '#fff', 'line-width': 9, 'line-offset': offset },
    },
    before,
  );
  map.addLayer(
    {
      id: 'wind',
      type: 'line',
      source: 'wind',
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'c'],
        'line-width': 6,
        'line-offset': offset,
      },
    },
    before,
  );
  // Where the open route starts, and the point being read off its profile.
  map.addSource('marks', { type: 'geojson', data: empty });
  map.addLayer({
    id: 'marks',
    type: 'circle',
    source: 'marks',
    paint: {
      'circle-radius': ['get', 'r'],
      'circle-color': ['get', 'c'],
      'circle-stroke-color': ['get', 'stroke'],
      'circle-stroke-width': 3,
    },
  });
  const pin = document.createElement('div');
  pin.className = 'rpin';
  const label = new maplibre.Marker({
    element: pin,
    anchor: 'bottom',
    offset: [0, -15],
  });
  const set = (id: string, features: Feature[]) =>
    map
      .getSource<GeoJSONSource>(id)
      ?.setData({ type: 'FeatureCollection', features });

  /** The open route's line, when it has one to draw on. */
  let opened: { id: string; line: Line; along: number[] } | null = null;
  const paint = () => {
    for (const [id, c] of colours())
      map.setFeatureState({ source: 'routes', id }, { c, on: true });
    for (const id of lines().keys())
      map.setFeatureState(
        { source: 'routes', id },
        { sel: id === opened?.id, dim: !!opened && id !== opened.id },
      );
  };
  const lift = () => {
    const ids = only([board.hovered ?? [], opened?.id ?? []].flat());
    map.setFilter('top-casing', ids);
    map.setFilter('top-line', ids);
  };
  const stretches = () => board.ride?.windStretches ?? [];
  const mark = () => {
    if (!opened) {
      label.remove();
      return set('marks', []);
    }
    const { id, line, along } = opened;
    const [start] = line;
    const marks = start
      ? [
          dot(start, {
            r: 7,
            c: board.wind ? INK : (colours().get(id) ?? UNSCORED),
            stroke: '#fff',
          }),
        ]
      : [];
    const metres = board.library?.routes.find((r) => r.id === id)?.distanceM;
    const at = board.scrub && pointAt(line, along, board.scrub.t);
    if (at && board.scrub && metres) {
      const { distance, height } = spot(
        board.scrub.t,
        board.library?.heights.get(id) ?? null,
        metres,
        stretches(),
        board.units,
      );
      pin.textContent = height ? `${distance} · ${height}` : distance;
      label.setLngLat(at).addTo(map);
      marks.push(dot(at, { r: 8, c: '#fff', stroke: INK }));
    } else label.remove();
    set('marks', marks);
  };
  let drawn: unknown;
  const wind = () => {
    const shown = opened && board.wind ? stretches() : null;
    if (shown === drawn) return;
    drawn = shown;
    set(
      'wind',
      opened && shown
        ? windPieces(opened.line, opened.along, shown).map(
            ({ effect, back, line: coordinates }) => ({
              type: 'Feature',
              geometry: { type: 'LineString', coordinates },
              properties: { c: WIND[effect], back },
            }),
          )
        : [],
    );
    mark();
  };
  let edited = editing();
  const select = () => {
    const line = board.selected && lines().get(board.selected);
    opened =
      board.selected && line && line.length > 1
        ? { id: board.selected, line, along: measure(line) }
        : null;
    if (edited === editing()) paint();
    else redraw();
    edited = editing();
    lift();
    wind();
    mark();
  };
  board.addEventListener('change', wind, { signal });
  board.addEventListener('scrub', mark, { signal });
  board.addEventListener('fit', () => fly(map), { signal });
  // A change of colours re-sorts the lines and repaints them from scratch, so a route that left drops its own.
  const redraw = () => {
    map.removeFeatureState({ source: 'routes' });
    map
      .getSource<GeoJSONSource>('routes')
      ?.setData(collection(lines(), colours()));
    paint();
    mark();
  };
  select();
  board.addEventListener('select', select, { signal });
  board.addEventListener('shortlist', redraw, { signal });
  board.addEventListener('tick', redraw, { signal });
  board.addEventListener(
    'library',
    () => {
      redraw();
      select();
    },
    { signal },
  );

  // Hover goes through the board, so a line and its row in the panel light together.
  board.addEventListener('hover', lift, { signal });
  map.on('mousemove', (event) => {
    const hits = map
      .queryRenderedFeatures(event.point, { layers: ['routes-hit'] })
      .map((hit) => String(hit.properties.id));
    if (opened && hits.includes(opened.id)) {
      const { lng, lat } = event.lngLat;
      board.scrubTo(nearest(opened.line, opened.along, [lng, lat]), 'map');
    } else board.scrubEnd('map');
    const id = hits[0] ?? null;
    map.getCanvas().style.cursor = id && id !== opened?.id ? 'pointer' : '';
    board.hover(id);
  });
  map.getCanvas().addEventListener(
    'mouseleave',
    () => {
      board.scrubEnd('map');
      board.hover(null);
    },
    { signal },
  );
  // Where lines overlap, a click opens the one that ranks highest. In Edit Library it ticks the top one.
  map.on('click', ({ point: { x, y } }) => {
    const hits = map
      .queryRenderedFeatures(
        [
          [x - 1, y - 1],
          [x + 1, y + 1],
        ],
        { layers: ['routes-hit'] },
      )
      .map((hit) => String(hit.properties.id));
    const best = board.recs?.rankings.find((r) => hits.includes(r.routeId));
    const id = editing() ? hits[0] : (best?.routeId ?? hits[0]);
    if (!id) return;
    if (editing()) board.tick(id);
    else board.select(id);
  });
}
