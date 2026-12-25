import { CloudOff, Route, TriangleAlert } from 'lucide-static';
import { on } from 'remix/component';
import { board } from './board.ts';
import { icon } from './icons.tsx';
import type { Banner, WindowCard } from './view.ts';

// ponytail: Safari's button waits for a public App Store listing.
const CHROME =
  'https://chromewebstore.google.com/detail/ride-on/ckoikfoejfcaphmdnpomgcmealkecoep';

const shape = (kind: string, width: number) => (
  <span class={`sk ${kind}`} style={{ width: `${width}px` }} />
);

/** The best pick, before there is one (board 6a). */
export const cardShape = (late = false) => (
  <div class={late ? 'card sk-card late' : 'card sk-card'} aria-hidden="true">
    {shape('pill', 104)}
    <div class="hero">
      <div class="f1 minw0">
        {shape('h', 168)}
        {shape('', 116)}
        {shape('', 146)}
      </div>
      {shape('n', 44)}
    </div>
    <div class="chips">
      {shape('pill', 78)}
      {shape('pill', 114)}
      {shape('pill', 116)}
      {shape('pill', 60)}
    </div>
    {shape('t', 172)}
  </div>
);

// Each row's name, start and weather.
const ROWS = [
  [148, 116, 160],
  [176, 104, 148],
  [132, 122, 166],
  [188, 110, 154],
  [156, 118, 162],
] as const;

/** The list's shape, until the routes are in. It holds back a moment, so a last visit can take its place. */
export const placeholders = () => (
  <>
    {cardShape(true)}
    <div class="late" aria-hidden="true">
      <div class="section-h">{shape('h', 86)}</div>
      <div class="list">
        {ROWS.map(([name, start, weather]) => (
          <div key={name} class="row">
            <div class="score">{shape('s', 24)}</div>
            <div class="f1 minw0">
              {shape('t', name)}
              {shape('l', start)}
              {shape('l', weather)}
            </div>
          </div>
        ))}
      </div>
    </div>
  </>
);

/** Nothing loaded, and there's no last visit to show (board 6c). */
export const failedCard = (retry: () => void) => (
  <div class="card empty" role="alert">
    <div class="e-icon quiet">{icon(CloudOff)}</div>
    <h2>Couldn't load your routes</h2>
    <p>Check your connection and try again.</p>
    <div class="e-acts">
      <button class="btn tint" type="button" mix={on('click', retry)}>
        Try Again
      </button>
    </div>
  </div>
);

/** No routes yet (SPEC §7.6). */
export const emptyCard = () => (
  <div class="card empty">
    <div class="e-icon">{icon(Route)}</div>
    <h2>Import routes from cycle.travel</h2>
    <p>Install the extension, open a journey on cycle.travel and save it.</p>
    <div class="e-acts">
      <a class="btn tint" href={CHROME} target="_blank" rel="noreferrer">
        Add to Chrome
      </a>
    </div>
    <div class="sub">
      Saved routes show up here and on the map straight away.
    </div>
  </div>
);

/** The last ask failed: what's on show instead, and a way to ask again (board 4d). */
export const staleLine = (text: string) => (
  <div class="stale-line" role="status">
    {icon(CloudOff)}
    <span class="f1">{text}</span>
    <button class="link" type="button" mix={on('click', () => board.retry())}>
      Try Again
    </button>
  </div>
);

/** One thing about the whole shortlist (boards 4a and 4b). */
export const bannerCard = ({ icon: name, text, action }: Banner) => (
  <div class="banner" role="status">
    {icon(name === 'cloudOff' ? CloudOff : TriangleAlert)}
    <span>
      {text}
      {action && (
        <button
          class="link"
          type="button"
          mix={on('click', () => board.openPage('home'))}
        >
          {action}
        </button>
      )}
    </span>
  </div>
);

/** Nothing fits the rider's own times, so here are others that would work (board 4c). */
export const otherTimes = (text: string, windows: WindowCard[]) => (
  <div>
    <div class="nw-h">
      <h2>No ride fits your window</h2>
      <div class="sub">{text}</div>
    </div>
    {windows.length > 0 && (
      <div class="nw">
        {windows.map(({ kind, name, score, when, ride, first }) => (
          <button
            key={kind}
            class={first ? 'nw-c first' : 'nw-c'}
            type="button"
            mix={on('click', () => board.chooseWindow(kind))}
          >
            <span class="nl">
              <b>{name}</b>
              <span class="nw-s">{score}</span>
            </span>
            <span class="sub">{when}</span>
            <span class="nw-r">{ride}</span>
          </button>
        ))}
      </div>
    )}
    <button
      class="btn wide"
      type="button"
      mix={on('click', () => board.openPage('home'))}
    >
      Choose My Own Times
    </button>
  </div>
);
