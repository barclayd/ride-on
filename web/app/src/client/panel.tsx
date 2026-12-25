import { isGold } from '@ride-on/core/score';
import {
  Check,
  Clock,
  Flag,
  LoaderCircle,
  Plus,
  Route,
  Search,
  Sparkles,
  TriangleAlert,
  Umbrella,
} from 'lucide-static';
import { clientEntry, type Handle, on, ref } from 'remix/component';
import { board } from './board.ts';
import { DetailView } from './detail.tsx';
import { colour, ICONS, icon, TONES } from './icons.tsx';
import { browserToday, panel, strip } from './view.ts';

/** Pointing at a row lifts its line on the map, and pointing at a line lights its row. */
const hover = (id: string) => [
  on<HTMLElement>('mouseenter', () => board.hover(id)),
  on<HTMLElement>('mouseleave', () => board.hover(null)),
];
const hovered = (id: string) => (board.hovered === id ? ' hover' : '');

/** The route's name, whose link covers its whole row: a click opens the detail here, ⌘-click a tab. */
const open = (id: string, name: string) => (
  <a
    class="open"
    href={`/routes/${id}`}
    data-route={id}
    mix={on('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      board.select(id);
    })}
  >
    {name}
  </a>
);

/** The panel's header and list (SPEC §6.1): best pick, shortlist, routes that don't fit, library. */
export const Panel = clientEntry(
  '/assets/panel.js#Panel',
  function Panel(handle: Handle) {
    let query = '';
    // The list as it was left, for coming back to it: its scroll, and the route that was opened.
    let shown = false;
    let top = 0;
    let last: string | null = null;
    // Browser only: the board is a module singleton, so it must never load or subscribe on the server.
    handle.queueTask(() => {
      board.addEventListener('change', () => handle.update(), {
        signal: handle.signal,
      });
      board.load();
    });

    return () => {
      const { library } = board;
      const view =
        library &&
        panel({
          routes: library.routes,
          shortlist: board.shortlist,
          recs: board.recs,
          checking: board.checking,
          recsFailed: board.recsFailed,
          query,
        });
      if (board.selected && library) {
        last = board.selected;
        return (
          <DetailView
            key={board.selected}
            id={board.selected}
            focus={shown}
            footer={view?.footer ?? null}
          />
        );
      }
      shown = !!view;
      return (
        <>
          <div class="panel-h">
            <label class="search">
              {icon(Search)}
              <input
                type="search"
                placeholder="Search routes"
                aria-label="Search routes"
                value={query}
                mix={on('input', (event) => {
                  query = event.currentTarget.value;
                  handle.update();
                })}
              />
            </label>
          </div>
          <div
            class={board.stale ? 'panel-s stale' : 'panel-s'}
            mix={[
              on('scroll', (event) => {
                top = event.currentTarget.scrollTop;
              }),
              ref((node) => {
                (node as HTMLElement).scrollTop = top;
                node
                  .querySelector<HTMLElement>(`[data-route="${last}"]`)
                  ?.focus();
                last = null;
              }),
            ]}
          >
            {!view ? (
              // ponytail: the designed loading and error states are 2.6 (SPEC §7.8).
              <p class="hint">
                {board.failed
                  ? "Couldn't load your routes."
                  : 'Loading your routes…'}
              </p>
            ) : (
              <>
                {view.best && (
                  <div
                    class={`card${hovered(view.best.id)}`}
                    mix={hover(view.best.id)}
                  >
                    <span
                      class={
                        view.best.pick === 'Best pick' ? 'pill' : 'pill plain'
                      }
                    >
                      {icon(view.best.pick === 'Best pick' ? Sparkles : Flag)}
                      {view.best.pick} · {view.best.day}
                    </span>
                    <div class="hero">
                      <div class="f1 minw0">
                        <h2>{open(view.best.id, view.best.name)}</h2>
                        <div class="dep">{view.best.dep}</div>
                        <div class="facts">{view.best.facts}</div>
                      </div>
                      <div class="hero-score">
                        <b class={view.best.gold ? 'gold live' : undefined}>
                          {view.best.score}
                        </b>
                        <span
                          class="bar rline"
                          style={{ background: colour(view.best.id) }}
                        />
                        <span>{view.best.word}</span>
                      </div>
                    </div>
                    <div class="chips">
                      {view.best.chips.map((chip) => (
                        <span key={chip.icon} class="chip">
                          {icon(ICONS[chip.icon])}
                          {chip.text}
                        </span>
                      ))}
                    </div>
                    <div class={`verdict ${view.best.verdict.tone}`}>
                      {icon(TONES[view.best.verdict.tone])}
                      {view.best.verdict.text}
                    </div>
                  </div>
                )}
                <div>
                  <div class="section-h">
                    <h3>Shortlist</h3>
                    <span>{view.count}</span>
                  </div>
                  {view.rows.length ? (
                    <div class="list">
                      {view.rows.map((row) => (
                        <div
                          key={row.id}
                          class={`row${hovered(row.id)}`}
                          mix={hover(row.id)}
                        >
                          <div class="score">
                            <b class={row.gold ? 'gold' : undefined}>
                              {row.score}
                            </b>
                            <span
                              class="bar rline"
                              style={{ background: colour(row.id) }}
                            />
                          </div>
                          <div class="f1 minw0">
                            <div class="nl">
                              <span class="name">{open(row.id, row.name)}</span>
                              <span class="delta">{row.delta}</span>
                            </div>
                            <div class="sub">{row.l1}</div>
                            <div class="sub">{row.l2}</div>
                            {row.below && (
                              <div class="sub warn">
                                {icon(TriangleAlert)}
                                {row.below}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    !board.shortlist.length && (
                      <p class="hint">
                        Add routes from your library to see when to ride them.
                      </p>
                    )
                  )}
                </div>
                {view.doesntFit.length > 0 && (
                  <div>
                    <div class="section-h">
                      <h3>Doesn't Fit Your Window</h3>
                    </div>
                    <div class="list">
                      {view.doesntFit.map((row) => (
                        <div
                          key={row.id}
                          class={`row${hovered(row.id)}`}
                          mix={hover(row.id)}
                        >
                          <div class="score">
                            {icon(Clock)}
                            <span
                              class="bar rline"
                              style={{ background: colour(row.id) }}
                            />
                          </div>
                          <div class="f1 minw0">
                            <div class="name">{open(row.id, row.name)}</div>
                            <div class="sub">{row.facts}</div>
                            <div class="sub">{row.reason}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {view.library.length > 0 && (
                  <div>
                    <div class="section-h">
                      <h3>Library</h3>
                      <span>{view.libraryCount}</span>
                    </div>
                    <div class="list">
                      {view.library.map((row) => (
                        <div
                          key={row.id}
                          class={`row lib${hovered(row.id)}`}
                          mix={hover(row.id)}
                        >
                          <div class="thumb">{icon(Route)}</div>
                          <div class="f1 minw0">
                            <div class="name">{open(row.id, row.name)}</div>
                            <div class="sub">{row.facts}</div>
                            <div class="sub">{row.src}</div>
                          </div>
                          <button
                            class="add"
                            type="button"
                            aria-label={`Add ${row.name} to your shortlist`}
                            mix={on('click', (event) => {
                              event.stopPropagation();
                              board.add(row.id);
                            })}
                          >
                            {icon(Plus)}Add
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {view.footer && (
                  <div class="footer">
                    {view.footer.updated}
                    {view.footer.attribution.map(({ text, url }) => (
                      <>
                        <br />
                        <a href={url} target="_blank" rel="noreferrer">
                          {text}
                        </a>
                      </>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      );
    };
  },
);

/** The next seven days (SPEC §8), each with its top ride's score. Choosing one re-ranks the shortlist. */
export const DayStrip = clientEntry(
  '/assets/panel.js#DayStrip',
  function DayStrip(handle: Handle) {
    // The server doesn't know the rider's date, so the strip starts in the browser.
    let today: string | null = null;
    handle.queueTask(() => {
      board.addEventListener('change', () => handle.update(), {
        signal: handle.signal,
      });
      today = browserToday();
      handle.update();
    });

    return () => {
      const waiting = !board.failed && (!board.library || board.asking);
      if (!today || (!board.days.length && !waiting)) return null;
      const { tiles, summary } = strip(board.days, board.day, today);
      return (
        <>
          <p class="sr">{summary}</p>
          {tiles.map((tile) => (
            <button
              key={tile.date}
              class={`day${tile.selected ? ' sel' : ''}${tile.kind === 'off' ? ' off' : ''}`}
              type="button"
              aria-pressed={tile.selected}
              aria-label={tile.label}
              disabled={tile.kind === 'off'}
              mix={on('click', () => board.chooseDay(tile.date))}
            >
              <span class="day-n">{tile.name}</span>
              <span class="track">
                <span class="dbar" style={{ height: `${tile.height}px` }} />
              </span>
              <span class={tile.gold ? 'day-s gold' : 'day-s'}>
                {tile.kind === 'rain' ? icon(Umbrella) : tile.text}
              </span>
            </button>
          ))}
        </>
      );
    };
  },
);

/**
 * What floats over the map, outside the panel because the panel clips: the forecast pill, the
 * full-shortlist sheet and the swap's undo toast (design/up/Prototype.dc.html).
 */
export const Overlays = clientEntry(
  '/assets/panel.js#Overlays',
  function Overlays(handle: Handle) {
    handle.queueTask(() => {
      board.addEventListener('change', () => handle.update(), {
        signal: handle.signal,
      });
    });

    return () => {
      const { pop, toast, recs } = board;
      const ranking = (id: string) =>
        recs?.rankings.find((r) => r.routeId === id) ??
        recs?.unranked.find((r) => r.routeId === id);
      return (
        <>
          {board.asking && (
            <div class="checkpill glass" role="status">
              {icon(LoaderCircle, 'spin')}Checking the forecast…
            </div>
          )}
          {pop && (
            <div
              class="pop glass"
              role="dialog"
              aria-label="Your shortlist is full"
              mix={on('keydown', (event) => {
                if (event.key === 'Escape') board.cancel();
              })}
            >
              <div class="pop-h">
                <h3>Your shortlist is full</h3>
                <div class="sub">
                  Choose one to swap out for {board.name(pop.add)}. A shortlist
                  holds 12.
                </div>
              </div>
              {/* Native radios, so arrow keys move the choice; the dot is drawn by .radio. */}
              <div class="pop-l">
                {board.shortlist.map((id) => {
                  const r = ranking(id);
                  const picked = id === pop.out;
                  return (
                    <label key={id} class={`pop-r${picked ? ' on' : ''}`}>
                      <input
                        class="sr"
                        type="radio"
                        name="swap-out"
                        value={id}
                        checked={picked}
                        mix={on('change', () => board.choose(id))}
                      />
                      <span class={`radio${picked ? ' on' : ''}`}>
                        {picked && icon(Check)}
                      </span>
                      <span class="name">{board.name(id)}</span>
                      {r?.best ? (
                        <>
                          <b class={isGold(r.best.score) ? 'gold' : undefined}>
                            {Math.round(r.best.score)}
                          </b>
                          <span
                            class="bar rline"
                            style={{ background: colour(id) }}
                          />
                        </>
                      ) : (
                        <span class="sub">
                          {r?.verdict.status === 'doesnt_fit'
                            ? "Doesn't fit"
                            : '–'}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
              <div class="pop-a">
                <button
                  class="btn"
                  type="button"
                  mix={on('click', () => board.cancel())}
                >
                  Cancel
                </button>
                <button
                  class="btn tint"
                  type="button"
                  mix={[
                    on('click', () => board.swap()),
                    ref((node) => (node as HTMLElement).focus()),
                  ]}
                >
                  Swap
                </button>
              </div>
            </div>
          )}
          {toast && (
            <div class="toast glass" role="status">
              <span>{toast.text}</span>
              {toast.undo && (
                <button
                  class="btn"
                  type="button"
                  mix={on('click', () => board.undo())}
                >
                  Undo
                </button>
              )}
            </div>
          )}
        </>
      );
    };
  },
);
