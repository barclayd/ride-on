import { addDays, localDate, longWeekday, speed } from '@ride-on/core/format';
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  CirclePause,
  Clock,
  Clock2,
  Clock9,
  Cloud,
  CloudRain,
  Gauge,
  Minus,
  Mountain,
  Plus,
  Repeat,
  Route,
  ShieldCheck,
  Sun,
  Thermometer,
  ThermometerSnowflake,
  ThermometerSun,
  Timer,
  Umbrella,
  UserRound,
  Waves,
  Wind,
} from 'lucide-static';
import { type Handle, on, type RemixNode, ref } from 'remix/component';
import { board } from './board.ts';
import { icon } from './icons.tsx';
import {
  ANY,
  backBy,
  backTimes,
  CLIMBING,
  COLDEST,
  COMFORT,
  clamp,
  DIAL,
  degreeText,
  distanceScale,
  dragged,
  type Envelope,
  FIRST_DISTANCE,
  type Floor,
  fixedFloor,
  floorText,
  type Grab,
  GUSTS,
  grab,
  HOTTEST,
  leaveAt,
  leaveTimes,
  levelOptions,
  monthBars,
  monthlyFloor,
  monthsOf,
  NO_GUST_LIMIT,
  type Option,
  oneFloor,
  optionsWith,
  type Page,
  type Patch,
  RAIN,
  RAMP,
  RAMP_GRADIENT,
  RECENT,
  rainOptions,
  rainValue,
  rangeText,
  SUNSHINE,
  stepLimit,
  stepOptions,
  stepSpeed,
  temperatureFits,
  type User,
  windFits,
} from './prefs.ts';
import { type Show, speedIn } from './units.ts';
import { MET_OFFICE, retrievedText, shownDay } from './view.ts';

type Fields<K extends keyof NonNullable<Patch['preferences']>> = NonNullable<
  NonNullable<Patch['preferences']>[K]
>;
const prefer = (preferences: NonNullable<Patch['preferences']>) =>
  board.edit({ preferences });
const limit = (minimumStandards: Fields<'minimumStandards'>) =>
  prefer({ minimumStandards });

const group = (title: string, body: RemixNode, note?: string) => (
  <div>
    {title && (
      <div class="section-h">
        <h3>{title}</h3>
      </div>
    )}
    {body}
    {note && <div class="sub note-u">{note}</div>}
  </div>
);
const tile = (svg: string, background: string) => (
  <span class="ico" style={{ background }}>
    {icon(svg)}
  </span>
);
const label = (text: string, sub?: string) => (
  <div class="f1">
    <span class="pl">{text}</span>
    {sub && <span class="sub">{sub}</span>}
  </div>
);
const row = (lead: RemixNode, text: string, end: RemixNode, sub?: string) => (
  <div class="prow">
    {lead}
    {label(text, sub)}
    {end}
  </div>
);
const toggle = (
  name: string,
  checked: boolean,
  change: (checked: boolean) => void,
  disabled = false,
) => (
  <button
    class={checked ? 'switch on' : 'switch'}
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={name}
    disabled={disabled}
    mix={on('click', () => change(!checked))}
  >
    <i />
  </button>
);
/** A native menu over its whole row, so the platform draws the list. */
const menu = (
  name: string,
  options: Option[],
  value: string,
  change: (value: string) => void,
  pill = false,
) => (
  <span
    class={pill ? 'tpill' : 'menu'}
    mix={on('change', (event) =>
      change((event.target as HTMLSelectElement).value),
    )}
  >
    {options.find((option) => option.value === value)?.label ?? value}
    {!pill && icon(ChevronsUpDown)}
    <select aria-label={name}>
      {options.map((option) => (
        <option
          key={option.value}
          value={option.value}
          selected={option.value === value}
        >
          {option.label}
        </option>
      ))}
    </select>
  </span>
);
const times = (values: string[]) =>
  values.map((value) => ({ value, label: value }));
/** Native radios, so arrow keys move the choice. */
export const segments = (
  name: string,
  options: Option[],
  value: string | null,
  change: (value: string) => void,
  extra = '',
  disabled = false,
) => (
  <fieldset class={`seg${extra}`} aria-label={name} disabled={disabled}>
    {options.map((option) => (
      <label key={option.value} class={option.value === value ? 'on' : ''}>
        <input
          class="sr"
          type="radio"
          name={name}
          value={option.value}
          checked={option.value === value}
          mix={on('change', () => change(option.value))}
        />
        {option.label}
      </label>
    ))}
  </fieldset>
);
export const stepper = (
  [less, more]: [string, string],
  step: (by: -1 | 1) => void,
) => (
  <span class="stepper">
    <button type="button" aria-label={less} mix={on('click', () => step(-1))}>
      {icon(Minus)}
    </button>
    <button type="button" aria-label={more} mix={on('click', () => step(1))}>
      {icon(Plus)}
    </button>
  </span>
);
const link = (href: string, text: string, sub: string) => (
  <a class="prow tap" href={href} target="_blank" rel="noreferrer">
    {label(text, sub)}
    {icon(ArrowUpRight, 'chev')}
  </a>
);

/** The one tinted action while Ride On is paused. The focus moves to the header when it goes. */
export function Resume(handle: Handle) {
  let view: Element | null = null;
  handle.signal.addEventListener('abort', () =>
    queueMicrotask(() => {
      if (document.activeElement === document.body)
        view?.querySelector<HTMLElement>('.icon-btn')?.focus();
    }),
  );
  return () => (
    <button
      class="btn tint"
      type="button"
      aria-disabled={board.pausing}
      mix={on('click', (event) => {
        view = event.currentTarget.closest('.view');
        board.resume();
      })}
    >
      Resume
    </button>
  );
}

/** Two handles on one track. The pointer moves the nearest; the hidden sliders take the keyboard. */
function Range(
  handle: Handle<{
    name: string;
    ends: [string, string];
    low: number;
    high: number;
    step: number;
    values: [number, number];
    text: (value: number) => string;
    ramp?: boolean;
    change: (values: [number, number]) => void;
  }>,
) {
  let held: 0 | 1 | null = null;
  const move = (end: 0 | 1, value: number) => {
    const { step, values, change } = handle.props;
    const [a, b] = values;
    const next: [number, number] = end
      ? [a, Math.max(value, a + step)]
      : [Math.min(value, b - step), b];
    if (next[end] !== values[end]) change(next);
  };
  const drag = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    const { low, high, step, values } = handle.props;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    // The handles are 28px wide, and stay inside the track.
    const at =
      low + ((event.clientX - left - 14) / (width - 28)) * (high - low);
    const value = clamp(Math.round(at / step) * step, low, high);
    held ??= Math.abs(at - values[0]) < Math.abs(at - values[1]) ? 0 : 1;
    move(held, value);
  };
  return () => {
    const { name, ends, low, high, step, values, text, ramp } = handle.props;
    const [a, b] = values.map((value) =>
      clamp(((value - low) / (high - low)) * 100, 0, 100),
    );
    return (
      <fieldset
        class={ramp ? 'range ramp' : 'range'}
        aria-label={name}
        style={{ '--a': a, '--b': b }}
        mix={[
          on('pointerdown', (event) => {
            if (event.button) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            held = null;
            drag(event);
          }),
          on('pointermove', (event) => {
            if (held !== null) drag(event);
          }),
          on('lostpointercapture', () => {
            held = null;
          }),
        ]}
      >
        {ends.map((end, i) => (
          <input
            key={end}
            class="sr"
            type="range"
            aria-label={end}
            aria-valuetext={text(values[i] ?? low)}
            min={Math.min(low, values[0])}
            max={Math.max(high, values[1])}
            step={step}
            value={values[i]}
            mix={on('input', (event) =>
              move(i ? 1 : 0, Number(event.currentTarget.value)),
            )}
          />
        ))}
        <span class="rt" style={ramp ? { background: RAMP_GRADIENT } : {}} />
        {ramp ? (
          <>
            <span class="rd rd1" />
            <span class="rd rd2" />
          </>
        ) : (
          <span class="rf" />
        )}
        <span class="th ta" />
        <span class="th tb" />
      </fieldset>
    );
  };
}
const scale = (marks: { at: number; text: string }[]) => (
  <div class="rscale" aria-hidden="true">
    {marks.map(({ at, text }) => (
      <span key={text} style={{ '--p': at }}>
        {text}
      </span>
    ))}
  </div>
);

/** A page's header, whose title shows once the big one has scrolled away. */
function Sheet(
  handle: Handle<{
    title: string;
    sub?: string;
    back: string;
    close: () => void;
    /** Where the page was left, and what opened the page it comes back from. */
    left?: Left;
    /** Opened from another view, so the focus moves here with it. */
    focus: boolean;
    children?: RemixNode;
  }>,
) {
  let scrolled = false;
  return () => {
    const { title, sub, back, close, left, focus, children } = handle.props;
    return (
      <>
        <div class={scrolled ? 'panel-h scrolled' : 'panel-h'}>
          <button
            class="icon-btn"
            type="button"
            aria-label={back}
            mix={[
              on('click', close),
              ref((node) => {
                if (focus && !left?.open)
                  (node as HTMLElement).focus({ preventScroll: true });
              }),
            ]}
          >
            {icon(ChevronLeft)}
          </button>
          <div class="ph-title" aria-hidden="true">
            {title}
          </div>
          <span class="ph-sp" />
        </div>
        <div
          class="panel-s"
          tabindex={-1}
          mix={[
            on('scroll', (event) => {
              const { scrollTop } = event.currentTarget;
              if (left) left.top = scrollTop;
              if (scrollTop > 40 === scrolled) return;
              scrolled = !scrolled;
              handle.update();
            }),
            ref((node) => {
              if (!left) return;
              (node as HTMLElement).scrollTop = left.top;
              node
                .querySelector<HTMLElement>(`[data-open="${left.open}"]`)
                ?.focus({ preventScroll: true });
              left.open = null;
            }),
          ]}
        >
          <div class="dt">
            <h1>{title}</h1>
            {sub && <div class="sub">{sub}</div>}
          </div>
          {children}
        </div>
      </>
    );
  };
}

const METHODS: Record<string, string> = {
  apple: 'Apple',
  google: 'Google',
  passkey: 'Passkey',
};
export type Account = { email: string | null; providers: string[] };
export type Left = { top: number; open: string | null };

const SHORT_PAUSES = [
  { value: '3', label: '3 days' },
  { value: '7', label: '1 week' },
];
const UNTIL_RESUMED = 'resume';

/** The preferences' first page (SPEC §7.4). */
export function PreferencesView(
  handle: Handle<{
    user: User;
    account: Account;
    left: Left;
    focus: boolean;
  }>,
) {
  const opens = (page: Page, name: string, lead: RemixNode, value: string) => (
    <button
      class="prow tap"
      type="button"
      data-open={name}
      mix={on('click', () => {
        handle.props.left.open = name;
        board.openPage(page);
      })}
    >
      {lead}
      {label(name)}
      <span class="pv">{value}</span>
      {icon(ChevronRight, 'chev')}
    </button>
  );

  const goodRide = ({ settings, preferenceLevels }: User, u: Show) => {
    const { temperature, wind, preferDryRoads, climbing, recentRides } =
      settings.preferences;
    return group(
      'What Makes a Good Ride',
      <div class="list">
        {opens(
          'temperature',
          'Ideal Temperature',
          tile(Thermometer, '#ff9500'),
          rangeText(temperature.comfortMinC, temperature.comfortMaxC, u),
        )}
        {opens(
          'wind',
          'Comfortable Wind',
          tile(Wind, '#32ade6'),
          speed(wind.comfortableHeadwindKph, u),
        )}
        {row(
          tile(Sun, '#ffcc00'),
          'Sunshine',
          menu(
            'Sunshine',
            levelOptions(SUNSHINE, preferenceLevels.sunshine),
            preferenceLevels.sunshine,
            (value) =>
              board.edit({
                preferenceLevels: {
                  sunshine: value as 'dont-mind' | 'nice' | 'important',
                },
              }),
          ),
        )}
        {row(
          tile(CloudRain, '#007aff'),
          'Rain',
          menu(
            'Rain',
            levelOptions(RAIN, preferenceLevels.rain),
            preferenceLevels.rain,
            (value) =>
              board.edit({
                preferenceLevels: {
                  rain: value as 'dont-mind' | 'light-ok' | 'avoid',
                },
              }),
          ),
        )}
        {row(
          tile(Waves, '#3f7f9a'),
          'Prefer Dry Roads',
          toggle('Prefer Dry Roads', preferDryRoads, (preferDryRoads) =>
            prefer({ preferDryRoads }),
          ),
        )}
        {row(
          tile(Mountain, '#34c759'),
          'Climbing',
          menu('Climbing', CLIMBING, climbing.preference, (value) =>
            prefer({
              climbing: { preference: value as typeof climbing.preference },
            }),
          ),
        )}
        {row(
          tile(Repeat, '#af52de'),
          'Recently Ridden',
          menu('Recently Ridden', RECENT, recentRides.mode, (value) =>
            prefer({ recentRides: { mode: value as typeof recentRides.mode } }),
          ),
        )}
      </div>,
      recentRides.mode === 'prefer-variety'
        ? `Prefer Variety scores a route lower if you rode it in the last ${recentRides.lookbackDays} days.`
        : undefined,
    );
  };

  const distances = ({ settings }: User, u: Show) => {
    const range = settings.preferences.distance;
    const shown = range && distanceScale(range, u);
    return group(
      'Distance',
      <div class="list">
        {row(
          tile(Route, '#30b0c7'),
          'Distance',
          <span class="pv">{shown?.text ?? 'Any'}</span>,
        )}
        <div class="pblock">
          {segments(
            'Distance limit',
            [
              { value: 'any', label: 'No limit' },
              { value: 'range', label: 'Choose a range' },
            ],
            range ? 'range' : 'any',
            (value) =>
              prefer({ distance: value === 'any' ? null : FIRST_DISTANCE(u) }),
          )}
          {shown && (
            <div>
              <Range
                name="Distance range"
                ends={['Shortest distance', 'Longest distance']}
                low={0}
                high={shown.high}
                step={5}
                values={[shown.from, shown.to]}
                text={(value) => `${value} ${u.distance}`}
                change={([from, to]) =>
                  prefer({ distance: shown.range(from, to) })
                }
              />
              {scale(
                [0, 50, 100].map((at) => ({
                  at,
                  text: String(Math.round((shown.high * at) / 100)),
                })),
              )}
            </div>
          )}
        </div>
      </div>,
      "Routes outside the range stay in your library, but aren't recommended.",
    );
  };

  const when = ({ settings }: User) => {
    const { window } = settings.planning;
    const own = window === 'daylight' ? null : window;
    const change = (window: { start: string; end: string } | 'daylight') =>
      board.edit({ planning: { window } });
    return group(
      'When',
      <div class="list">
        <div class="pblock">
          {segments(
            'When you ride',
            [
              { value: 'daylight', label: 'Daylight hours' },
              { value: 'times', label: 'Choose times' },
            ],
            own ? 'times' : 'daylight',
            (value) =>
              change(
                value === 'daylight'
                  ? 'daylight'
                  : { start: '09:00', end: '14:00' },
              ),
          )}
        </div>
        {own && (
          <>
            {row(
              tile(Clock9, '#ff9500'),
              'Leave After',
              menu(
                'Leave After',
                times(leaveTimes(own.start)),
                own.start,
                (value) => change(leaveAt(own, value)),
                true,
              ),
            )}
            {row(
              tile(Clock2, '#5856d6'),
              'Back By',
              menu(
                'Back By',
                times(backTimes(own.end)),
                own.end,
                (value) => change(backBy(own, value)),
                true,
              ),
            )}
          </>
        )}
      </div>,
      'Ride On finds the best start inside this window, every day.',
    );
  };

  const dealBreakers = ({ settings }: User, u: Show) => {
    const {
      minimumTemperature,
      maximumTemperatureC,
      maximumGustKph,
      maximumPrecipitationProbability,
    } = settings.preferences.minimumStandards;
    const rain = rainValue(maximumPrecipitationProbability);
    return group(
      'Deal-Breakers',
      <div class="list">
        {opens(
          'temperature',
          'Never Colder Than',
          tile(ThermometerSnowflake, '#007aff'),
          floorText(minimumTemperature, thisMonth(settings.timeZone), u),
        )}
        {opens(
          'temperature',
          'Never Hotter Than',
          tile(ThermometerSun, '#ff3b30'),
          degreeText(maximumTemperatureC ?? null, u),
        )}
        {opens(
          'wind',
          'Gust Limit',
          tile(Wind, '#667894'),
          maximumGustKph == null ? 'None' : speed(maximumGustKph, u),
        )}
        {row(
          tile(Umbrella, '#30b0c7'),
          'Chance of Rain',
          menu('Chance of Rain', rainOptions(rain), rain, (value) =>
            limit({
              maximumPrecipitationProbability:
                value === ANY ? null : Number(value) / 100,
            }),
          ),
        )}
      </div>,
      'A ride past any of these is marked Below your minimums, whatever it scores.',
    );
  };

  const riding = ({ settings: { riding } }: User, u: Show) =>
    group(
      'Riding',
      <div class="list">
        {row(
          tile(Gauge, '#34c759'),
          'Average Speed',
          <>
            <span class="pv">{speed(riding.averageSpeedKph, u)}</span>
            {stepper(['Average speed, slower', 'Average speed, faster'], (by) =>
              board.edit({
                riding: {
                  averageSpeedKph: stepSpeed(riding.averageSpeedKph, by, u),
                },
              }),
            )}
          </>,
        )}
        {row(
          tile(Timer, '#8e8e93'),
          'Try Departures Every',
          menu(
            'Try Departures Every',
            stepOptions(riding.departureStepMinutes),
            String(riding.departureStepMinutes),
            (value) =>
              board.edit({ riding: { departureStepMinutes: Number(value) } }),
          ),
        )}
      </div>,
      'Sets how long each route takes you, so departures fit your window.',
    );

  const weather = ({ weatherProviderId }: User) => {
    const provider = weatherProviderId || 'custom';
    const known = board.providers.find(({ id }) => id === provider);
    const retrieved = retrievedText(board.recs, new Date());
    return group(
      'Weather',
      <div class="list">
        {row(
          tile(Cloud, '#5e8bb5'),
          'Forecast Provider',
          menu(
            'Forecast Provider',
            optionsWith(
              board.providers
                .filter(({ configured }) => configured)
                .map(({ id, name }) => ({ value: id, label: name })),
              provider,
              known?.name ?? (board.providers.length ? 'Custom' : '…'),
            ),
            provider,
            (value) =>
              board.edit({
                weatherProviderId: value as Patch['weatherProviderId'],
              }),
          ),
        )}
        {retrieved &&
          row(
            tile(Clock, '#8e8e93'),
            'Forecast Retrieved',
            <span class="pv">{retrieved}</span>,
          )}
      </div>,
      'Every score uses this forecast. Surface water and recent temperatures always come from Apple Weather.',
    );
  };

  const units = (u: Show) => {
    const save = (next: Show) =>
      board.edit({
        units: {
          temperature: next.temperature === '°F' ? 'F' : 'C',
          windSpeed: next.wind === 'mph' ? 'mph' : 'kmh',
        },
      });
    const pair = (...values: string[]) =>
      values.map((value) => ({ value, label: value }));
    return group(
      'Units',
      <div class="list plain">
        {row(
          null,
          'Temperature',
          segments(
            'Temperature unit',
            pair('°C', '°F'),
            u.temperature,
            (value) =>
              save({ ...u, temperature: value === '°F' ? '°F' : '°C' }),
            ' sm',
          ),
        )}
        {row(
          null,
          'Speed',
          segments(
            'Speed unit',
            pair('km/h', 'mph'),
            u.wind,
            (value) => save({ ...u, wind: value === 'mph' ? 'mph' : 'km/h' }),
            ' sm',
          ),
        )}
        {row(
          null,
          'Distance',
          segments(
            'Distance unit',
            pair('km', 'mi'),
            u.distance,
            (value) =>
              board.edit({ display: { unit: value === 'mi' ? 'mi' : 'km' } }),
            ' sm',
          ),
        )}
      </div>,
    );
  };

  const pause = ({ pause, settings }: User) => {
    const today = localDate(new Date(), settings.timeZone);
    const until = (value: string) =>
      value === UNTIL_RESUMED ? null : addDays(today, Number(value));
    const options = [
      ...SHORT_PAUSES,
      { value: UNTIL_RESUMED, label: 'Until I resume' },
    ];
    return group(
      '',
      <div class="list">
        {row(
          tile(CirclePause, '#8e8e93'),
          'Pause Ride On',
          toggle(
            'Pause Ride On',
            board.paused,
            (on) => (on ? board.pause(until('7')) : board.resume()),
            board.pausing,
          ),
          'Hide forecasts, scores and alerts. Your routes stay listed.',
        )}
        {board.paused && (
          <div class="pblock">
            {segments(
              'Pause for',
              options,
              options.find(({ value }) => until(value) === pause?.until)
                ?.value ?? null,
              (value) => board.pause(until(value)),
              ' auto',
              board.pausing,
            )}
          </div>
        )}
      </div>,
    );
  };

  const account = ({ email, providers }: Account) =>
    group(
      'Account',
      <div class="list">
        {row(
          tile(UserRound, 'light-dark(#1c1c1e, #48484a)'),
          'Email',
          <span class="pv">{email ?? 'Unknown'}</span>,
        )}
        {providers.length > 0 &&
          row(
            tile(ShieldCheck, '#34c759'),
            'Sign-In Methods',
            <span class="pv">
              {providers.map((id) => METHODS[id] ?? id).join(', ')}
            </span>,
          )}
      </div>,
    );

  return () => {
    const { user, account: signedIn, left, focus } = handle.props;
    const u = board.units;
    return (
      <Sheet
        title="Preferences"
        sub="Changes re-rank your rides straight away."
        back="Back to routes"
        close={() => board.close()}
        left={left}
        focus={focus}
      >
        {goodRide(user, u)}
        {distances(user, u)}
        {when(user)}
        {dealBreakers(user, u)}
        {riding(user, u)}
        {weather(user)}
        {units(u)}
        {pause(user)}
        {account(signedIn)}
        {group(
          '',
          // data-rmx-document: a full page load, so the last rider's board doesn't stay in memory.
          <form
            class="list plain"
            method="post"
            action="/sign-out"
            data-rmx-document
          >
            <button class="prow tap danger" type="submit">
              Sign Out
            </button>
          </form>,
          "You'll stay signed in on your other devices.",
        )}
        {ABOUT}
      </Sheet>
    );
  };
}

const ABOUT = group(
  'About',
  <div class="list plain">
    {link(
      'https://www.openstreetmap.org/copyright',
      'OpenStreetMap',
      'Map data © OpenStreetMap contributors',
    )}
    {link('https://protomaps.com', 'Protomaps', 'Basemap')}
    {link(
      'https://mapterhorn.com/attribution',
      'Mapterhorn',
      'Terrain and hillshading',
    )}
    {link(
      'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
      'Ordnance Survey',
      'Contains OS data © Crown copyright and database right 2026',
    )}
    {link(
      'https://open-meteo.com/en/docs/elevation-api',
      'Open-Meteo',
      'Elevation, from the Copernicus DEM',
    )}
    {link(
      MET_OFFICE,
      'Met Office',
      'Powered by Met Office data. Contains Met Office data licensed under the Open Government Licence v3.0.',
    )}
    {link(
      'https://developer.apple.com/weatherkit/data-source-attribution/',
      'Apple Weather',
      'Surface water and recent temperatures',
    )}
    {row(null, 'Version', <span class="pv">1.0</span>)}
  </div>,
);

/** The rider's month, from 0. */
const thisMonth = (timeZone: string) =>
  Number(localDate(new Date(), timeZone).slice(5, 7)) - 1;
/** Dimmed while the scores behind them are on their way. */
const dimmed = (extra: string) => (board.stale ? `${extra} stale` : extra);
const fitsNote = () => {
  const { recs } = board;
  return recs
    ? `${longWeekday(shownDay(recs) ?? '')}'s forecast for each route, start to finish.`
    : undefined;
};

/** Ideal Temperature, with the two temperature deal-breakers. */
export function TemperatureView(
  handle: Handle<{ user: User; focus: boolean }>,
) {
  let month = thisMonth(handle.props.user.settings.timeZone);

  const coldest = (user: User, u: Show) => {
    const floor = user.settings.preferences.minimumStandards.minimumTemperature;
    const months = monthsOf(floor);
    const monthly = floor?.kind === 'monthly';
    const bars = monthBars(months, u);
    const value = months[month] ?? null;
    const save = (minimumTemperature: Floor | null) =>
      limit({ minimumTemperature });
    return (
      <>
        {row(
          null,
          'Never Colder Than',
          <>
            <span class="pv">
              {monthly && `${bars[month]?.short} `}
              {degreeText(value, u)}
            </span>
            {stepper(
              ['Never colder than, lower', 'Never colder than, higher'],
              (by) => {
                const next = stepLimit(value, by, COLDEST);
                save(
                  monthly
                    ? monthlyFloor(months.with(month, next))
                    : fixedFloor(next),
                );
              },
            )}
          </>,
        )}
        {row(
          null,
          'Vary by Month',
          toggle(
            'Vary by Month',
            monthly,
            (on) => save(on ? monthlyFloor(months) : oneFloor(months, month)),
            !floor,
          ),
        )}
        {monthly && (
          <div class="pblock">
            <fieldset class="months" aria-label="Month to set">
              {bars.map((bar, i) => (
                <label
                  key={bar.short}
                  class={i === month ? 'month on' : 'month'}
                >
                  <input
                    class="sr"
                    type="radio"
                    name="month"
                    aria-label={bar.label}
                    checked={i === month}
                    mix={on('change', () => {
                      month = i;
                      handle.update();
                    })}
                  />
                  <span class="m-v">{bar.text}</span>
                  <span class="m-b" style={{ height: `${bar.height}px` }} />
                  <span class="m-n">{bar.name}</span>
                </label>
              ))}
            </fieldset>
            <div class="sub">
              Pick a month, then set its limit above. The others keep theirs.
            </div>
          </div>
        )}
      </>
    );
  };

  return () => {
    const { user } = handle.props;
    const u = board.units;
    const { temperature, minimumStandards } = user.settings.preferences;
    const { comfortMinC, comfortMaxC } = temperature;
    const hottest = minimumStandards.maximumTemperatureC ?? null;
    const fits = temperatureFits(board.recs, temperature, u);
    return (
      <Sheet
        title="Ideal Temperature"
        back="Back to Preferences"
        close={() => board.openPage('home')}
        focus={handle.props.focus}
      >
        <div class="card">
          <div class="tr-read">
            <b>{rangeText(comfortMinC, comfortMaxC, u)}</b>
            <span class="sub">The range you'd happily ride in</span>
          </div>
          <div>
            <Range
              name="Ideal temperature range"
              ends={['Coldest', 'Hottest']}
              low={RAMP.low}
              high={RAMP.high}
              step={1}
              values={[comfortMinC, comfortMaxC]}
              text={(value) => degreeText(value, u)}
              ramp
              change={([comfortMinC, comfortMaxC]) =>
                prefer({ temperature: { comfortMinC, comfortMaxC } })
              }
            />
            {scale(
              [0, 10, 20, 30].map((c) => ({
                at: ((c - RAMP.low) / (RAMP.high - RAMP.low)) * 100,
                text: degreeText(c, u),
              })),
            )}
          </div>
          <div class="sub">
            A ride that starts or ends outside it scores lower. Never Colder
            Than and Never Hotter Than are the hard limits.
          </div>
        </div>
        {group(
          '',
          <div class="list plain">
            {row(
              null,
              'Seasonal Scoring',
              toggle(
                'Seasonal Scoring',
                temperature.seasonalTolerance === 'cooler-winters',
                (on) =>
                  prefer({
                    temperature: {
                      seasonalTolerance: on ? 'cooler-winters' : 'none',
                    },
                  }),
              ),
            )}
          </div>,
          'Cooler or cloudier rides can score higher when conditions are typical for the area and time of year.',
        )}
        {fits.length > 0 &&
          group(
            'How Your Routes Fit',
            <div class={dimmed('card fits')}>
              {fits.map((fit) => (
                <div key={fit.id} class="tfit">
                  <span class="name">{fit.name}</span>
                  <span class="tbar">
                    <span
                      class="tideal"
                      style={{
                        left: `${fit.ideal[0]}%`,
                        right: `${fit.ideal[1]}%`,
                      }}
                    />
                    <span
                      class="tspan"
                      style={{
                        left: `${fit.span[0]}%`,
                        right: `${fit.span[1]}%`,
                        background: fit.background,
                      }}
                    />
                  </span>
                  <span class={fit.ok ? 'pv ok' : 'pv'}>{fit.text}</span>
                </div>
              ))}
            </div>,
            fitsNote(),
          )}
        {group(
          'Deal-Breakers',
          <div class="list plain">
            {coldest(user, u)}
            {row(
              null,
              'Never Hotter Than',
              <>
                <span class="pv">{degreeText(hottest, u)}</span>
                {stepper(
                  ['Never hotter than, lower', 'Never hotter than, higher'],
                  (by) =>
                    limit({
                      maximumTemperatureC: stepLimit(hottest, by, HOTTEST),
                    }),
                )}
              </>,
            )}
          </div>,
          'Rides outside these are marked Below your minimums.',
        )}
      </Sheet>
    );
  };
}

const RINGS = [10, 20, 30, 40, 50];
/** The wind the rider is happy with, seen from above: they ride up the page. */
const dial = (wind: Envelope, tailwind: boolean, u: Show) => {
  const { x, y, k } = DIAL;
  const head = wind.head * k;
  const cross = wind.cross * k;
  const gust = Math.min(wind.gust ?? DIAL.gust, DIAL.gust) * k;
  const tail = Math.max(cross, gust * 0.94);
  const angle = (48 * Math.PI) / 180;
  const gx = x + (gust + 7) * Math.sin(angle);
  const gy = y - (gust + 7) * Math.cos(angle);
  const right = gx > 218;
  const half = `A${cross} ${tail} 0 0 1 ${x - cross} ${y}Z`;
  const gusts =
    wind.gust === null ? 'No gust limit' : `Gusts ${speedIn(wind.gust, u)}`;
  return (
    <svg
      class="dial"
      viewBox="0 0 300 292"
      role="img"
      aria-label={`Happy with ${speed(wind.head, u)} of headwind, ${speedIn(wind.cross, u)} of crosswind and any tailwind. ${
        wind.gust === null
          ? 'No gust limit'
          : `Gust limit ${speedIn(wind.gust, u)}`
      }.`}
    >
      {RINGS.map((kph) => (
        <circle key={kph} class="dl-r" cx={x} cy={y} r={kph * k} />
      ))}
      <path class="dl-r" d="M150 26V266M30 146H270" />
      <path
        class="dl-e"
        d={`M${x - cross} ${y}A${cross} ${head} 0 0 1 ${x + cross} ${y}${half}`}
      />
      <path class="dl-t" d={`M${x + cross} ${y}${half}`} />
      {wind.gust !== null && <circle class="dl-g" cx={x} cy={y} r={gust} />}
      <path
        class="dl-y"
        d={`M${x} ${y + 9}V${y - 8}M${x - 6} ${y - 2}L${x} ${y - 8}L${x + 6} ${y - 2}`}
      />
      <circle class="dl-h" cx={x} cy={y - head} r="6.5" />
      <circle class="dl-h" cx={x - cross} cy={y} r="6.5" />
      <circle class="dl-h" cx={x + cross} cy={y} r="6.5" />
      <text class="dl-l mid" x={x} y="14">
        Headwind {speedIn(wind.head, u)}
      </text>
      <text class="dl-l" x={x - cross - 13} y={y - 8} text-anchor="end">
        {speedIn(wind.cross, u)}
      </text>
      <text class="dl-l" x={x + cross + 13} y={y - 8}>
        {speedIn(wind.cross, u)}
      </text>
      <text
        class="dl-s"
        x={right ? 300 : gx}
        y={right ? 40 : gy}
        text-anchor={right ? 'end' : 'start'}
      >
        {gusts}
      </text>
      <text class={tailwind ? 'dl-l on mid' : 'dl-s mid'} x={x} y="286">
        {tailwind ? 'Tailwind, preferred' : 'Tailwind, any'}
      </text>
    </svg>
  );
};

/** Comfortable Wind: the dial and its limits move together. */
export function WindView(handle: Handle<{ user: User; focus: boolean }>) {
  let held: Grab | null = null;

  const saves: Record<Grab, (kph: number) => void> = {
    head: (kph) => prefer({ wind: { comfortableHeadwindKph: kph } }),
    cross: (kph) => prefer({ wind: { comfortableCrosswindKph: kph } }),
    gust: (kph) => limit({ maximumGustKph: kph >= NO_GUST_LIMIT ? null : kph }),
  };
  /** The pointer, from the rider's place on the dial. */
  const place = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    const { left, top, width } = event.currentTarget.getBoundingClientRect();
    const zoom = 300 / width;
    return [
      (event.clientX - left) * zoom - DIAL.x,
      (event.clientY - top) * zoom - DIAL.y,
    ] as const;
  };

  const slider = (
    name: string,
    edge: Grab,
    value: number,
    { low, high }: { low: number; high: number },
    text: string,
  ) => (
    <label class="pblock">
      <span class="nl">
        <span>{name}</span>
        <span class="pv">{text}</span>
      </span>
      <input
        class="slider"
        type="range"
        min={low}
        max={high}
        value={value}
        aria-valuetext={text}
        style={{
          '--v': `${clamp(((value - low) / (high - low)) * 100, 0, 100)}%`,
        }}
        mix={on('input', (event) =>
          saves[edge](Number(event.currentTarget.value)),
        )}
      />
    </label>
  );

  return () => {
    const { wind, minimumStandards } = handle.props.user.settings.preferences;
    const u = board.units;
    const limits: Envelope = {
      head: wind.comfortableHeadwindKph,
      cross: wind.comfortableCrosswindKph,
      gust: minimumStandards.maximumGustKph ?? null,
    };
    const tailwind = !!wind.preferTailwind;
    const fits = windFits(board.recs, limits, u);
    return (
      <Sheet
        title="Comfortable Wind"
        back="Back to Preferences"
        close={() => board.openPage('home')}
        focus={handle.props.focus}
      >
        <div class="card dialc">
          <div
            class="dialw"
            mix={[
              on('pointerdown', (event) => {
                if (event.button) return;
                held = grab(...place(event), limits);
                if (held)
                  event.currentTarget.setPointerCapture(event.pointerId);
              }),
              on('pointermove', (event) => {
                if (!held) return;
                const kph = dragged(held, ...place(event));
                if (kph !== limits[held]) saves[held](kph);
              }),
              on('lostpointercapture', () => {
                held = null;
              }),
            ]}
          >
            {dial(limits, tailwind, u)}
          </div>
          <div class="sub">
            You ride up the page. The shaded shape is wind you're happy with,
            and the dashed ring is your gust limit, in {u.wind}.
          </div>
        </div>
        {group(
          'Ideal Wind',
          <div class="list">
            <div class="pblock">
              {segments(
                'Ideal wind',
                [
                  { value: 'calm', label: 'Calm' },
                  { value: 'tailwind', label: 'Tailwind' },
                ],
                tailwind ? 'tailwind' : 'calm',
                (value) =>
                  prefer({ wind: { preferTailwind: value === 'tailwind' } }),
              )}
            </div>
          </div>,
          tailwind
            ? "Rides with the wind behind you rank higher, even when it's breezier."
            : "Rides with the least wind rank highest. A tailwind doesn't earn extra points.",
        )}
        {group(
          'Limits',
          <div class="list plain">
            {slider(
              'Headwind',
              'head',
              limits.head,
              COMFORT,
              speed(limits.head, u),
            )}
            {slider(
              'Crosswind',
              'cross',
              limits.cross,
              COMFORT,
              speed(limits.cross, u),
            )}
            {slider(
              'Gusts',
              'gust',
              limits.gust ?? NO_GUST_LIMIT,
              GUSTS,
              limits.gust === null ? 'None' : speed(limits.gust, u),
            )}
          </div>,
          'Wind over your headwind or crosswind comfort scores lower. Gusts over the limit mark a ride Below your minimums.',
        )}
        {fits.length > 0 &&
          group(
            'How Your Routes Fit',
            <div class={dimmed('list plain fits')}>
              {fits.map((fit) => (
                <div key={fit.id} class="prow">
                  {label(fit.name, fit.sub)}
                  <span class={fit.ok ? 'pv ok' : 'pv'}>{fit.text}</span>
                </div>
              ))}
            </div>,
            fitsNote(),
          )}
      </Sheet>
    );
  };
}
