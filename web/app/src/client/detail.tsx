import { localDate } from '@ride-on/core/format';
import type { Rain } from '@ride-on/core/rain';
import type { TemperaturePanel } from '@ride-on/core/temperature';
import type { WindEffect, WindStretch } from '@ride-on/core/types';
import {
  CalendarCheck,
  CalendarPlus,
  ChevronDown,
  ChevronLeft,
  ChevronsUpDown,
  CircleMinus,
  CirclePause,
  Clock,
  Cloud,
  CloudOff,
  CloudRain,
  Download,
  ExternalLink,
  LoaderCircle,
  Mountain,
  Route,
  Thermometer,
  Trash2,
  TriangleAlert,
  Waves,
  Wind,
} from 'lucide-static';
import { type Handle, on, type RemixNode, ref } from 'remix/component';
import { board } from './board.ts';
import { ics } from './calendar.ts';
import { foot, mark } from './credits.tsx';
import { dayButton } from './days.tsx';
import {
  type Detail,
  detail,
  type NoteIcon,
  type Scored,
  type SkyShare,
  type StateIcon,
} from './detail.ts';
import { colour, ICONS, icon, TONES } from './icons.tsx';
import { Resume, segments, stepper } from './prefs.tsx';
import { BOX, EFFECTS, profile, spot, WIDTH } from './profile.ts';
import { pill } from './rows.tsx';
import { browserToday, footerOf } from './view.ts';
import { stepWindow, type When } from './when.ts';

const NOTES: Record<NoteIcon, string> = {
  limit: TriangleAlert,
  distance: Route,
  cloud: Cloud,
  temperature: Thermometer,
  wind: Wind,
  rain: CloudRain,
  water: Waves,
};
const STATES: Record<StateIcon, string> = {
  paused: CirclePause,
  route: Route,
  waiting: LoaderCircle,
  elevation: Mountain,
  window: Clock,
  gap: CloudOff,
  failed: CloudOff,
};
const WIND: Record<WindEffect, string> = {
  tailwind: 'var(--band-great)',
  crosswind: 'var(--status-crosswind)',
  headwind: 'var(--status-headwind)',
  light: 'var(--status-not-in-contention)',
};
const SKY: Record<SkyShare['kind'], string> = {
  sunny: '#ffcc00',
  sunnyIntervals: 'color-mix(in srgb, #ffcc00 50%, transparent)',
  other: '#8e8e93',
  unknown: 'var(--fill-tertiary)',
};

const section = (title: string, body: RemixNode) => (
  <div>
    <div class="section-h">
      <h3>{title}</h3>
    </div>
    {body}
  </div>
);

const bar = (
  parts: { colour: string; share: number }[],
  start: string,
  finish: string,
) => (
  <div class="share" aria-hidden="true">
    <div class="share-bar">
      {parts.map((part) => (
        <span style={{ flex: `${part.share}`, background: part.colour }} />
      ))}
    </div>
    <div class="share-ends">
      <span>{start}</span>
      <span>{finish}</span>
    </div>
  </div>
);

const link = (text: RemixNode, url: string) => (
  <a href={url} target="_blank" rel="noreferrer">
    {text}
  </a>
);

const RING = 2 * Math.PI * 28;
const ring = (id: string, { score, gold }: Scored) => (
  <div class="ringw">
    <svg class="ring" viewBox="0 0 64 64" aria-hidden="true">
      <circle class="ring-t" cx="32" cy="32" r="28" />
      <circle
        class="ring-v"
        cx="32"
        cy="32"
        r="28"
        transform="rotate(-90 32 32)"
        stroke-dasharray={RING.toFixed(1)}
        stroke-dashoffset={(RING * (1 - score / 100)).toFixed(1)}
        style={{ stroke: colour(id) }}
      />
    </svg>
    <b class={gold ? 'gold live' : undefined}>{score}</b>
  </div>
);

const TICK = (2 * Math.PI * 44) / 72;
const POINTS = [
  { name: 'N', at: 0, x: 52, y: 24 },
  { name: 'E', at: 90, x: 82, y: 56 },
  { name: 'S', at: 180, x: 52, y: 86 },
  { name: 'W', at: 270, x: 22, y: 56 },
];
/** The arrow runs right across the dial, so it hides the letter at either end of it. */
const crossed = (at: number, from: number) => {
  const turn = Math.abs(at - from) % 180;
  return Math.min(turn, 180 - turn) < 20;
};
const compass = ({ from, speed, unit }: NonNullable<Scored['wind']>) => (
  <div class="cwrap">
    <svg class="compass" viewBox="0 0 104 104" aria-hidden="true">
      <circle
        class="tk"
        cx="52"
        cy="52"
        r="44"
        stroke-dasharray={`1 ${(TICK - 1).toFixed(3)}`}
        transform="rotate(-90.5 52 52)"
      />
      {[0, 90, 180, 270].map((turn) => (
        <line
          class="tk-m"
          x1="52"
          x2="52"
          y1="4"
          y2="12"
          transform={`rotate(${turn} 52 52)`}
        />
      ))}
      {POINTS.filter(({ at }) => from === null || !crossed(at, from)).map(
        ({ name, at, x, y }) => (
          <text key={name} class={at ? undefined : 'cn'} x={x} y={y}>
            {name}
          </text>
        ),
      )}
      {from !== null && (
        <g transform={`rotate(${from + 180} 52 52)`}>
          <line class="ar" x1="52" x2="52" y1="96" y2="75" />
          <circle class="ah" cx="52" cy="96" r="3.5" />
          <line class="ar" x1="52" x2="52" y1="29" y2="12" />
          <path class="ah" d="M52 7 l-6 9 h12 z" />
        </g>
      )}
    </svg>
    <div class="cspd">
      <b>{speed}</b>
      <small>{unit}</small>
    </div>
  </div>
);

const forecast = ({ hours, windUnit }: Scored) => {
  const rows = [
    ['Temperature', hours.map((hour) => hour.temperature)],
    [`Wind, ${windUnit}`, hours.map((hour) => hour.wind)],
    [`Gusts, ${windUnit}`, hours.map((hour) => hour.gusts)],
    ['Rain', hours.map((hour) => hour.rain)],
  ] as const;
  return (
    <div class="fcw">
      <table class="fc">
        <thead>
          <tr>
            <td />
            {hours.map((hour) => (
              <th key={hour.time} scope="col">
                {hour.time}
                {hour.sky && icon(ICONS[hour.sky.icon])}
                {hour.sky && <span class="sr">{hour.sky.text}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, values]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {values.map((value) => (
                <td>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** Core draws it in a 100×100 box; the chart's plot is 284×128, 12 down. */
const plotX = (x: number) => x * 2.84;
const plotY = (y: number) => 12 + y * 1.28;
const temperature = (panel: TemperaturePanel) => {
  const [first, last] = [panel.ends[0], panel.ends.at(-1)];
  return (
    <div class="card">
      <div>
        <div class="wn-h">{panel.headline}</div>
        {panel.usual && <div class="sub">{panel.usual.sub}</div>}
      </div>
      <svg
        class="tchart"
        viewBox="0 0 320 164"
        role="img"
        aria-label={`${panel.headline}. Air from ${first?.label} to ${last?.label}.`}
      >
        <rect
          class="tc-range"
          x="0"
          width="284"
          y={plotY(panel.high.y)}
          height={plotY(panel.low.y) - plotY(panel.high.y)}
        />
        {panel.ticks.map(({ y, label }) => (
          <g key={label}>
            <line class="gl" x1="0" x2="284" y1={plotY(y)} y2={plotY(y)} />
            <text class="tc-tick" x="320" y={plotY(y) + 3.5}>
              {label}
            </text>
          </g>
        ))}
        {[panel.high, panel.low].map(({ y, label }) => (
          <text key={label} class="tc-edge" x="320" y={plotY(y) + 3.5}>
            {label}
          </text>
        ))}
        <g transform="translate(0 12) scale(2.84 1.28)">
          {panel.usual && <path class="tc-usual" d={panel.usual.band} />}
          {panel.feels && <path class="tc-feels" d={panel.feels} />}
          <path class="tc-air" d={panel.air} />
        </g>
        {panel.mark && (
          <circle
            class={`tc-ext ${panel.mark.cool ? 'cool' : 'warm'}`}
            r="4"
            cx={Math.min(279, Math.max(5, plotX(panel.mark.x)))}
            cy={plotY(panel.mark.y)}
          />
        )}
        {panel.ends.map(({ x, y, label, above, end }) => (
          <g key={`${end}`}>
            <circle
              class="tc-dot"
              r="4"
              cx={Math.min(280, Math.max(4, plotX(x)))}
              cy={plotY(y)}
            />
            <text
              class="tc-tag"
              x={end ? 284 : 0}
              y={plotY(y) + (above ? -9 : 19)}
              text-anchor={end ? 'end' : 'start'}
            >
              {label}
            </text>
          </g>
        ))}
        <text class="tc-x" x="0" y="160">
          {panel.from}
        </text>
        <text class="tc-x" x="284" y="160" text-anchor="end">
          {panel.to}
        </text>
      </svg>
      <div class="legend">
        <span>
          <i class="k-air" />
          Temperature
        </span>
        {panel.feels && (
          <span>
            <i class="k-feels" />
            Feels like
          </span>
        )}
        <span>
          <i class="k-range" />
          {panel.range}
        </span>
        {panel.usual && (
          <span>
            <i class="k-usual" />
            Usual in {panel.usual.month}
          </span>
        )}
      </div>
    </div>
  );
};

const rainHours = ({ hours }: Rain) => (
  <ol class="rh">
    {hours.map((hour) => (
      <li
        key={hour.time}
        class={`l${hour.level}${hour.level > 0 ? ' wet' : ''}`}
      >
        <span class="rh-t">{hour.time}</span>
        <b>{hour.chance}%</b>
        <span class="rh-b">
          <span style={{ width: `${hour.chance}%` }} />
        </span>
        <span>{hour.word}</span>
        <span class="rh-m">{hour.mm} mm</span>
      </li>
    ))}
  </ol>
);

const rainAndRoads = ({ rain, roads }: Scored) => (
  <div class="card">
    {rain && (
      <div>
        <div class="wn-h">{rain.headline}</div>
        <div class="sub">{rain.sentence}</div>
      </div>
    )}
    {rain && !rain.dry && rainHours(rain)}
    {roads && (
      <div class="road">
        <div>
          <div class="wn-h">{roads.headline}</div>
          {roads.sentence && <div class="sub">{roads.sentence}</div>}
        </div>
        <div class="share">
          <div class="road-bar" role="img" aria-label={roads.label}>
            {roads.segments.map(({ kind, left, width }) => (
              <span
                class={kind}
                style={{ left: `${left}%`, width: `${width}%` }}
              />
            ))}
          </div>
          <div class="share-ends" aria-hidden="true">
            <span>Start</span>
            <span>Finish</span>
          </div>
        </div>
        <div class="legend">
          <span>
            <i class="k-water" />
            Surface water
          </span>
          <span>
            <i class="k-dry" />
            Dry
          </span>
        </div>
        {roads.attribution && mark(roads.attribution)}
      </div>
    )}
  </div>
);

const skyCard = ({ sky, start, finish }: Scored) =>
  sky && (
    <div class="card">
      <div class="stack">
        {sky.headline && (
          <div class="sky-h">
            {icon(ICONS[sky.headline.icon])}
            {sky.headline.text}
          </div>
        )}
        {bar(
          sky.shares.map(({ kind, share }) => ({ colour: SKY[kind], share })),
          start,
          finish,
        )}
        <div class="legend">
          {sky.shares.map(({ kind, name, text }) => (
            <span key={kind}>
              <i style={{ background: SKY[kind] }} />
              {name}
              <b>{text}</b>
            </span>
          ))}
        </div>
      </div>
    </div>
  );

const windCard = ({ wind, start, finish }: Scored) =>
  wind && (
    <div class="card">
      <div class="wn">
        {compass(wind)}
        <div class="minw0">
          <div class="wn-h">{wind.title}</div>
          <div class="sub">
            {wind.speed} {wind.unit} on average
          </div>
          {wind.gusts && (
            <div class={wind.gusts.warn ? 'sub warn' : 'sub'}>
              {wind.gusts.title}
            </div>
          )}
        </div>
      </div>
      {bar(
        wind.blocks.map(({ effect, share }) => ({
          colour: WIND[effect],
          share,
        })),
        start,
        finish,
      )}
      <div class="legend">
        {wind.legend.map(({ effect, name, speed, share }) => (
          <span key={effect}>
            <i style={{ background: WIND[effect] }} />
            {name}
            <b>{[speed, share].filter(Boolean).join(' · ')}</b>
          </span>
        ))}
      </div>
      <div class="tg">
        <span aria-hidden="true">Show wind on the map</span>
        <button
          class={board.wind ? 'switch on' : 'switch'}
          type="button"
          role="switch"
          aria-checked={board.wind}
          aria-label="Show wind on the map"
          mix={on('click', () => board.showWind(!board.wind))}
        >
          <i />
        </button>
      </div>
    </div>
  );

const download = (file: Blob, name: string) => {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), {
    href: url,
    download: name,
  }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

/** Subscribes to the scrub by itself, so a moving pointer redraws the chart and nothing else. */
function Along(
  handle: Handle<{
    id: string;
    metres: number;
    stretches: WindStretch[];
  }>,
) {
  board.addEventListener('scrub', () => handle.update(), {
    signal: handle.signal,
  });
  const move = on<HTMLElement, 'pointermove'>('pointermove', (event) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const t = ((event.clientX - left) / width) * (BOX / WIDTH);
    board.scrubTo(Math.min(1, Math.max(0, t)), 'profile');
  });
  const end = () => board.scrubEnd('profile');
  const verb = matchMedia('(hover: hover)').matches ? 'Move' : 'Drag';

  return () => {
    const { id, metres, stretches } = handle.props;
    const heights = board.library?.heights.get(id);
    const chart = profile(heights ?? null, metres, stretches, board.units);
    const waiting = heights === undefined;
    if (!waiting && !chart) return null;
    const { scrub } = board;
    const at =
      scrub && spot(scrub.t, heights ?? null, metres, stretches, board.units);
    const x = scrub ? scrub.t * WIDTH : 0;
    const hint = waiting
      ? ''
      : heights
        ? `${verb} along the profile to find a point on the map.`
        : "Elevation isn't available for this route, so its hills aren't shown.";
    return section(
      'Along the Route',
      <>
        <div class="card">
          <div class="pread">
            <div class={at ? 'sub off' : 'sub'}>{hint}</div>
            <b>{at?.read}</b>
          </div>
          <div
            class="prof"
            mix={[move, on('pointerleave', end), on('pointercancel', end)]}
          >
            {waiting || !chart ? (
              <svg
                class="profile"
                viewBox={`0 0 ${BOX} ${stretches.length ? 154 : 138}`}
                aria-hidden="true"
              />
            ) : (
              <svg
                class="profile"
                viewBox={chart.viewBox}
                role="img"
                aria-label={chart.label}
              >
                {chart.hills && (
                  <>
                    <defs>
                      <linearGradient id="hills" x1="0" y1="0" x2="0" y2="1">
                        <stop class="es0" offset="0" />
                        <stop class="es1" offset="1" />
                      </linearGradient>
                    </defs>
                    {chart.hills.grid.map(({ y, label }) => (
                      <g key={label}>
                        <line class="gl" x1="0" x2={WIDTH} y1={y} y2={y} />
                        <text x={BOX} y={y + 3.5} text-anchor="end">
                          {label}
                        </text>
                      </g>
                    ))}
                    <path d={chart.hills.area} fill="url(#hills)" />
                    <path class="eline" d={chart.hills.line} />
                    {!at && (
                      <>
                        <circle
                          class="dot"
                          r="3.5"
                          cx={chart.hills.peak.x}
                          cy={chart.hills.peak.y}
                        />
                        <text
                          class="pk"
                          x={chart.hills.peak.labelX}
                          y={chart.hills.peak.y - 8}
                          text-anchor="middle"
                        >
                          {chart.hills.peak.label}
                        </text>
                      </>
                    )}
                  </>
                )}
                {chart.wind.map((piece) => (
                  <rect
                    x={piece.x}
                    y="126"
                    width={piece.width}
                    height="8"
                    rx="2"
                    style={{ fill: WIND[piece.effect] }}
                  />
                ))}
                {chart.ticks.map((tick, i) => (
                  <text
                    key={tick.label}
                    x={tick.x}
                    y={chart.tickY}
                    text-anchor={i ? 'middle' : 'start'}
                  >
                    {tick.label}
                  </text>
                ))}
                {at && (
                  <>
                    <line
                      class="cur"
                      x1={x}
                      x2={x}
                      y1={chart.hills ? 16 : 122}
                      y2={chart.wind.length ? 138 : 118}
                    />
                    <circle class="cur-dot" r="5" cx={x} cy={at.y ?? 130} />
                  </>
                )}
              </svg>
            )}
          </div>
          {stretches.length > 0 && (
            <div class="legend">
              {(['tailwind', 'crosswind', 'headwind'] as const).map(
                (effect) => (
                  <span key={effect}>
                    <i style={{ background: WIND[effect] }} />
                    {EFFECTS[effect]}
                  </span>
                ),
              )}
            </div>
          )}
        </div>
        {heights && (
          <div class="sub note-u">
            Elevation from{' '}
            {link('Open-Meteo', 'https://open-meteo.com/en/docs/elevation-api')}{' '}
            and Copernicus.
          </div>
        )}
      </>,
    );
  };
}

const scoredTop = (id: string, scored: Scored) => (
  <>
    <div class="card">
      <div class="vc">
        {ring(id, scored)}
        <div class="minw0">
          <div class="vc-band">{scored.word}</div>
          <div class={`verdict ${scored.verdict.tone}`}>
            {icon(TONES[scored.verdict.tone])}
            {scored.verdict.text}
          </div>
          {scored.sub && <div class="sub">{scored.sub}</div>}
        </div>
      </div>
      {scored.notes.length > 0 && (
        <div class="notes">
          {scored.notes.map((note) => (
            <div key={note.icon}>
              {icon(NOTES[note.icon])}
              <span>{note.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  </>
);

/** When to Ride (SPEC §7.9): this ride's own days, starts and window. */
const whenCard = (
  when: When,
  departures: Scored['departures'],
  open: boolean,
  toggle: () => void,
  plan: Detail['plan'],
  change: (plan: () => void) => void,
) => {
  const ends = (side: 'start' | 'end', name: string) => (
    <div class="wown">
      <span>{name}</span>
      <b>{when.own[side]}</b>
      {stepper([`${name}, earlier`, `${name}, later`], (by) =>
        board.chooseRideWindow(stepWindow(when.own, side, by)),
      )}
    </div>
  );
  return (
    <div class="when">
      {section(
        'When to Ride',
        <div class="card">
          <fieldset class="rweek" aria-label="This ride's best score each day">
            {when.tiles.map((tile) =>
              dayButton(tile, (day) => board.chooseRideDay(day)),
            )}
          </fieldset>
          {departures.length > 0 && (
            <div class="dtiles">
              {departures.map((tile, i) => (
                <button
                  key={i}
                  class={tile.selected ? 'dtile sel' : 'dtile'}
                  type="button"
                  aria-pressed={tile.selected}
                  mix={on('click', () => board.depart(i))}
                >
                  <b>{tile.time}</b>
                  <span class="dscore">
                    <span class={tile.gold ? 'gold' : undefined}>
                      {tile.score}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
          <div class="wtime">
            <button
              class="wt"
              type="button"
              aria-expanded={open}
              mix={on('click', toggle)}
            >
              <span>Ride window</span>
              <span class="menu">
                {when.text}
                {icon(ChevronsUpDown)}
              </span>
            </button>
            {open &&
              segments('Ride window', when.modes, when.mode, (mode) =>
                board.chooseRideWindow(
                  mode === 'own'
                    ? when.own
                    : mode === 'daylight'
                      ? 'daylight'
                      : null,
                ),
              )}
            {open && when.mode === 'own' && (
              <>
                {ends('start', 'Leave after')}
                {ends('end', 'Back by')}
              </>
            )}
          </div>
          {plan?.text && (
            <div class="planned">
              {icon(CalendarCheck)}
              <span class="f1">{plan.text}</span>
              <button
                class="link"
                type="button"
                mix={on('click', () => change(() => board.unplan()))}
              >
                Remove
              </button>
            </div>
          )}
          {plan?.action && (
            <button
              class="btn tint"
              type="button"
              mix={on('click', () => change(() => board.plan()))}
            >
              {plan.action}
            </button>
          )}
        </div>,
      )}
    </div>
  );
};

const scoredRest = (scored: Scored) => (
  <>
    {scored.hours.length > 0 &&
      section(
        'Forecast on the Ride',
        <div class="card">{forecast(scored)}</div>,
      )}
    {scored.temperature &&
      section('Temperature on the Ride', temperature(scored.temperature))}
    {(scored.rain || scored.roads) &&
      section(
        scored.roads ? 'Rain and Roads' : 'Rain on the Ride',
        rainAndRoads(scored),
      )}
    {scored.sky && section('Sky on the Ride', skyCard(scored))}
    {scored.wind && section('Wind on the Ride', windCard(scored))}
    {section(
      `Why It Scored ${scored.score}`,
      <>
        <div class="list">
          {scored.factors.map((factor) => (
            <div key={factor.name} class="frow">
              <div class="nl">
                <span class="fname">{factor.name}</span>
                <b>{factor.score}</b>
              </div>
              <div class="ftrack">
                <span style={{ width: `${factor.score}%` }} />
              </div>
              <div class="sub">{factor.text}</div>
            </div>
          ))}
        </div>
        <div class="sub note-u">{scored.why}</div>
      </>,
    )}
  </>
);

/** One route in the panel (SPEC §7.2). Keyed by its id, so the next one starts at the top. */
export function DetailView(
  handle: Handle<{
    id: string;
    /** Opened from the list, so the keyboard goes with it. */
    focus: boolean;
  }>,
) {
  let scrolled = false;
  let calendar = false;
  let timing = false;
  /** The button that was pressed goes, so the keyboard moves to the one in its place. */
  const changePlan = async (change: () => void) => {
    timing = false;
    change();
    await handle.update();
    if (document.activeElement === document.body)
      document
        .querySelector<HTMLElement>('.planned .link, .when .btn')
        ?.focus({ preventScroll: true });
  };

  const actions = (d: Detail) => (
    <div class="list acts">
      {d.scored && (
        <>
          <button
            class="act"
            type="button"
            aria-expanded={calendar}
            mix={on('click', () => {
              calendar = !calendar;
              handle.update();
            })}
          >
            {icon(CalendarPlus)}Add to Calendar
            <span class="act-t">
              {d.scored.calendar.when}
              {icon(ChevronDown, calendar ? 'up' : '')}
            </span>
          </button>
          {calendar && (
            <>
              <a
                class="act in"
                href={d.scored.calendar.google}
                target="_blank"
                rel="noreferrer"
              >
                Google Calendar
              </a>
              <button
                class="act in"
                type="button"
                mix={on('click', () => {
                  if (!d.scored) return;
                  const { ride } = d.scored.calendar;
                  const type = 'text/calendar;charset=utf-8';
                  download(
                    new Blob([ics(ride, new Date())], { type }),
                    `${d.name}.ics`,
                  );
                })}
              >
                Apple Calendar or Outlook
              </button>
            </>
          )}
        </>
      )}
      {d.cycleTravel && (
        <a class="act" href={d.cycleTravel} target="_blank" rel="noreferrer">
          {icon(ExternalLink)}Open in cycle.travel
        </a>
      )}
      {d.gpx && (
        <button
          class="act"
          type="button"
          mix={on('click', async () => {
            const file = await board.gpx(d.id);
            if (file) download(file, `${d.name}.gpx`);
          })}
        >
          {icon(Download)}Download GPX
        </button>
      )}
      {d.listed && (
        <button
          class="act"
          type="button"
          mix={on('click', () => board.remove(d.id))}
        >
          {icon(CircleMinus)}Remove from shortlist
        </button>
      )}
      <button
        class="act danger"
        type="button"
        mix={on('click', () => board.askDelete([d.id]))}
      >
        {icon(Trash2)}Delete Route
      </button>
    </div>
  );

  return () => {
    const { id, focus } = handle.props;
    const { library, rideRecs, rideDay, user } = board;
    const now = new Date();
    const route = library?.routes.find((r) => r.id === id);
    const d =
      route &&
      detail({
        route,
        listed: board.shortlist.includes(id),
        recs: rideRecs,
        recsFailed: board.rideFailed,
        pick: board.ridePick,
        when:
          user && rideDay
            ? {
                week: board.week,
                day: rideDay,
                window: board.rideWindow,
                usual: user.settings.planning.window,
                plan: board.planOf(id),
                today: rideRecs
                  ? localDate(now, rideRecs.timeZone)
                  : browserToday(),
              }
            : null,
        paused: board.paused,
        departure: board.departure,
        lastRidden: board.lastRidden.get(id) ?? null,
        origin: location.origin,
        units: board.units,
      });
    return (
      <>
        <div class={scrolled ? 'panel-h scrolled' : 'panel-h'}>
          <button
            class="icon-btn"
            type="button"
            aria-label="Back to Routes"
            mix={[
              on('click', () => board.close()),
              ref((node) => {
                if (focus) (node as HTMLElement).focus({ preventScroll: true });
              }),
            ]}
          >
            {icon(ChevronLeft)}
          </button>
          <div class="ph-title" aria-hidden="true">
            {d?.name}
          </div>
          <span class="ph-sp" />
        </div>
        <div
          class={board.rideStale ? 'panel-s stale' : 'panel-s'}
          tabindex={-1}
          mix={on('scroll', (event) => {
            const past = event.currentTarget.scrollTop > 40;
            if (past === scrolled) return;
            scrolled = past;
            handle.update();
          })}
        >
          {!d ? (
            <p class="hint">This route isn't in your library.</p>
          ) : (
            <>
              <div class="dt">
                {d.pick && pill(d.pick)}
                <h1>{d.name}</h1>
                {d.dep && <div class="dep">{d.dep}</div>}
                <div class="facts">{d.facts}</div>
              </div>
              {d.state && (
                <div class="card">
                  <div class="pc">
                    {icon(
                      STATES[d.state.icon],
                      d.state.icon === 'waiting' ? 'spin' : '',
                    )}
                    <div>
                      <div class="pc-t">{d.state.title}</div>
                      <div class="sub">{d.state.text}</div>
                    </div>
                  </div>
                  {d.state.icon === 'paused' && <Resume />}
                  {d.state.icon === 'failed' && (
                    <button
                      class="btn tint"
                      type="button"
                      mix={on('click', () => board.retry())}
                    >
                      Try Again
                    </button>
                  )}
                  {d.state.tryDaylight && (
                    <button
                      class="btn tint"
                      type="button"
                      mix={on('click', () =>
                        board.chooseRideWindow('daylight'),
                      )}
                    >
                      Try Any Daylight
                    </button>
                  )}
                  {d.state.icon === 'route' && (
                    <button
                      class="btn tint"
                      type="button"
                      mix={on('click', () => board.add(id))}
                    >
                      Add to Shortlist
                    </button>
                  )}
                  {d.state.icon === 'elevation' && (
                    <button
                      class="btn"
                      type="button"
                      mix={on('click', () => board.openPage('home'))}
                    >
                      Change Climbing Preference
                    </button>
                  )}
                </div>
              )}
              {d.scored && scoredTop(id, d.scored)}
              {d.when &&
                whenCard(
                  d.when,
                  d.scored?.departures ?? [],
                  timing,
                  () => {
                    timing = !timing;
                    handle.update();
                  },
                  d.plan,
                  changePlan,
                )}
              <Along
                id={id}
                metres={d.metres}
                stretches={d.scored?.stretches ?? []}
              />
              {d.scored && scoredRest(d.scored)}
              {actions(d)}
              {d.scored &&
                rideRecs &&
                foot(
                  footerOf(
                    rideRecs,
                    board.saved && rideRecs === board.recs,
                    now,
                  ),
                )}
            </>
          )}
        </div>
      </>
    );
  };
}
