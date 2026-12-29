import { localDate } from '@ride-on/core/format';
import { isGold } from '@ride-on/core/score';
import {
  Check,
  CirclePause,
  Clock,
  Flag,
  LoaderCircle,
  Plus,
  Route,
  Settings,
  Sparkles,
  TriangleAlert,
  Umbrella,
} from 'lucide-static';
import {
  clientEntry,
  type Handle,
  on,
  type RemixNode,
  ref,
} from 'remix/component';
import { board } from './board.ts';
import { foot } from './credits.tsx';
import { DetailView } from './detail.tsx';
import { editView, question } from './edit.tsx';
import { colour, ICONS, icon, TONES } from './icons.tsx';
import { type Page, pausedText, type User } from './prefs.ts';
import {
  type Account,
  type Left,
  PreferencesView,
  Resume,
  TemperatureView,
  WindView,
} from './prefs.tsx';
import { rerank } from './rerank.ts';
import { hover, hovered, search } from './rows.tsx';
import {
  bannerCard,
  cardShape,
  emptyCard,
  failedCard,
  otherTimes,
  placeholders,
  staleLine,
} from './states.tsx';
import { browserToday, panel, pausedRoutes, strip } from './view.ts';

/** What opened the preferences or Edit Library, for coming back to it. */
const PREFERENCES = 'preferences';
const LIBRARY = 'library';

/** The route's name, whose link covers its whole row: a click opens the detail here, ⌘-click a tab. */
const open = (id: string, name: string) => (
  <a
    class="open"
    href={`/routes/${id}`}
    data-open={id}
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

/** The library's own header, which Edit Library opens from. */
const libraryHeader = (count: string) => (
  <div class="section-h">
    <h3>Library</h3>
    <span class="sh-r">
      {count}
      <button
        class="link"
        type="button"
        aria-label="Edit Library"
        data-open={LIBRARY}
        mix={on('click', () => board.openPage('library'))}
      >
        Edit
      </button>
    </span>
  </div>
);
const allListed = () => <p class="hint">Every route is on your shortlist.</p>;

/** The panel's header and list (SPEC §6.1): best pick, shortlist, routes that don't fit, library. */
export const Panel = clientEntry(
  '/assets/panel.js#Panel',
  function Panel(handle: Handle<{ account: Account }>) {
    let query = '';
    // The list as it was left, for coming back to it: its scroll, and the route that was opened.
    let shown = false;
    let top = 0;
    let last: string | null = null;
    let left: Left = { top: 0, open: null };
    // How deep the panel was, so going in slides one way and coming back the other.
    let depth: number | null = null;
    let slide = '';
    // The list on show, and the scores in it.
    let pane: HTMLElement | null = null;
    let scores = board.recs;
    const update = async () => {
      const held =
        document.activeElement?.closest('.panel') &&
        (document.activeElement as HTMLElement);
      const settle = pane && scores !== board.recs ? rerank(pane) : null;
      scores = board.recs;
      await handle.update();
      settle?.();
      // A row that moves, and a button that goes once it's done its job, both drop the focus.
      if (held && document.activeElement === document.body)
        (held.isConnected
          ? held
          : document.querySelector<HTMLElement>('.panel .panel-s')
        )?.focus({ preventScroll: true });
    };
    // Browser only: the board is a module singleton, so it must never load or subscribe on the server.
    handle.queueTask(() => {
      board.addEventListener('change', update, { signal: handle.signal });
      board.load();
    });

    /** Every view the panel shows slides in as it opens, but not as the page loads. */
    const view = (key: string, level: number, body: RemixNode) => {
      if (depth !== null && depth !== level)
        slide = level > depth ? ' v-push' : ' v-pop';
      depth = level;
      return (
        <div key={key} class={`view${slide}`}>
          {body}
        </div>
      );
    };

    const pages: Record<Page, (user: User) => RemixNode> = {
      home: (user) => (
        <PreferencesView
          user={user}
          account={handle.props.account}
          left={left}
          focus={shown}
        />
      ),
      temperature: (user) => <TemperatureView user={user} focus={shown} />,
      wind: (user) => <WindView user={user} focus={shown} />,
      library: () => editView(query, searchField(), shown),
    };
    const searchField = () =>
      search(query, (text) => {
        query = text;
        handle.update();
      });

    return () => {
      const { library, user, page } = board;
      const list =
        library &&
        panel({
          routes: library.routes,
          shortlist: board.shortlist,
          recs: board.recs,
          checking: board.checking,
          recsFailed: board.recsFailed,
          asking: board.asking,
          saved: board.saved,
          next: board.next,
          now: new Date(),
          query,
          units: board.units,
        });
      if (board.selected && library) {
        last = board.selected;
        return view(
          board.selected,
          1,
          <DetailView
            id={board.selected}
            focus={shown}
            footer={list?.footer ?? null}
          />,
        );
      }
      if (page && user) {
        last = page === 'library' ? LIBRARY : PREFERENCES;
        const shownPage = view(
          page,
          page === 'home' || page === 'library' ? 1 : 2,
          pages[page](user),
        );
        shown = true;
        return shownPage;
      }
      left = { top: 0, open: null };
      shown = !!list;
      const empty = library?.routes.length === 0;
      // The first load: the routes are in and their scores aren't.
      const waiting = board.asking && !board.recs;
      return view(
        'list',
        0,
        <>
          <div class="panel-h">
            {empty || board.failed ? (
              <span class="ph-name">Ride On</span>
            ) : (
              searchField()
            )}
            {user && (
              <button
                class="icon-btn"
                type="button"
                aria-label="Preferences"
                data-open={PREFERENCES}
                mix={on('click', () => board.openPage('home'))}
              >
                {icon(Settings)}
              </button>
            )}
          </div>
          <div
            class={board.stale ? 'panel-s stale' : 'panel-s'}
            tabindex={-1}
            aria-busy={(!list && !board.failed) || waiting ? 'true' : undefined}
            mix={[
              on('scroll', (event) => {
                top = event.currentTarget.scrollTop;
              }),
              ref((node) => {
                pane = node as HTMLElement;
                pane.scrollTop = top;
                // The route it was may have been deleted.
                if (last)
                  (
                    node.parentElement?.querySelector<HTMLElement>(
                      `[data-open="${last}"]`,
                    ) ?? pane
                  ).focus();
                last = null;
              }),
            ]}
          >
            {board.failed ? (
              failedCard(() => board.retry())
            ) : !list ? (
              placeholders()
            ) : empty ? (
              emptyCard()
            ) : board.paused && user && library ? (
              <>
                <div class="card">
                  <div class="pc">
                    {icon(CirclePause)}
                    <div>
                      <div class="pc-t">
                        {pausedText(user.pause?.until ?? null).title}
                      </div>
                      <div class="sub">
                        {pausedText(user.pause?.until ?? null).text}
                      </div>
                    </div>
                  </div>
                  <Resume />
                </div>
                {pausedRoutes(
                  library.routes,
                  board.shortlist,
                  query,
                  board.units,
                ).map(({ title, count, rows }) => (
                  <div key={title}>
                    {title === 'Library' ? (
                      libraryHeader(count)
                    ) : (
                      <div class="section-h">
                        <h3>{title}</h3>
                        <span>{count}</span>
                      </div>
                    )}
                    {!rows.length && allListed()}
                    <div class="list">
                      {rows.map((row) => (
                        <div
                          key={row.id}
                          class={`row lib${hovered(row.id)}`}
                          mix={hover(row.id)}
                        >
                          <div class="thumb">{icon(Route)}</div>
                          <div class="f1 minw0">
                            <div class="name">{open(row.id, row.name)}</div>
                            <div class="sub">{row.facts}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <>
                {list.failed && staleLine(list.failed)}
                {list.banner && bannerCard(list.banner)}
                {list.noFit && otherTimes(list.noFit.text, list.noFit.windows)}
                {waiting && board.shortlist.length > 0 && !query && cardShape()}
                {list.best && (
                  <div
                    data-ride="best"
                    class={`card${hovered(list.best.id)}`}
                    mix={hover(list.best.id)}
                  >
                    <span
                      class={
                        list.best.pick === 'Best pick' ? 'pill' : 'pill plain'
                      }
                    >
                      {icon(list.best.pick === 'Best pick' ? Sparkles : Flag)}
                      {list.best.pick} · {list.best.day}
                    </span>
                    <div class="hero">
                      <div class="f1 minw0">
                        <h2>{open(list.best.id, list.best.name)}</h2>
                        <div class="dep">{list.best.dep}</div>
                        <div class="facts">{list.best.facts}</div>
                      </div>
                      <div class="hero-score">
                        <b class={list.best.gold ? 'gold live' : undefined}>
                          {list.best.score}
                        </b>
                        <span
                          class="bar rline"
                          style={{ background: colour(list.best.id) }}
                        />
                        <span>{list.best.word}</span>
                      </div>
                    </div>
                    <div class="chips">
                      {list.best.chips.map((chip) => (
                        <span key={chip.icon} class="chip">
                          {icon(ICONS[chip.icon])}
                          {chip.text}
                        </span>
                      ))}
                    </div>
                    <div class={`verdict ${list.best.verdict.tone}`}>
                      {icon(TONES[list.best.verdict.tone])}
                      {list.best.verdict.text}
                    </div>
                  </div>
                )}
                <div>
                  <div class="section-h">
                    <h3>Shortlist</h3>
                    <span>{list.count}</span>
                  </div>
                  {list.rows.length ? (
                    <div class="list">
                      {list.rows.map((row) => (
                        <div
                          key={row.id}
                          data-ride={row.id}
                          class={`row${hovered(row.id)}`}
                          mix={hover(row.id)}
                        >
                          <div class="score">
                            {row.waiting ? (
                              <span class="sk s" aria-hidden="true" />
                            ) : (
                              <b class={row.gold ? 'gold' : undefined}>
                                {row.score}
                              </b>
                            )}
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
                            {row.waiting ? (
                              <span
                                class="sk l"
                                style={{ width: '118px' }}
                                aria-hidden="true"
                              />
                            ) : (
                              <div class="sub">{row.l1}</div>
                            )}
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
                {list.doesntFit.length > 0 && (
                  <div>
                    <div class="section-h">
                      <h3>Doesn't Fit Your Window</h3>
                    </div>
                    <div class="list">
                      {list.doesntFit.map((row) => (
                        <div
                          key={row.id}
                          data-ride={row.id}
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
                {(list.library.length > 0 || !query.trim()) && (
                  <div>
                    {libraryHeader(list.libraryCount)}
                    {!list.library.length && allListed()}
                    <div class="list">
                      {list.library.map((row) => (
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
                {list.footer && foot(list.footer)}
              </>
            )}
          </div>
        </>,
      );
    };
  },
);

/** The page when the API can't be reached at all. There's no rider to load the panel for. */
export const Unreachable = clientEntry(
  '/assets/panel.js#Unreachable',
  function Unreachable() {
    return () => (
      <>
        <div class="panel-h">
          <span class="ph-name">Ride On</span>
        </div>
        <div class="panel-s">{failedCard(() => location.reload())}</div>
      </>
    );
  },
);

/** The next seven days (SPEC §8), each with its top ride's score. Choosing one re-ranks the shortlist. */
export const DayStrip = clientEntry(
  '/assets/panel.js#DayStrip',
  function DayStrip(handle: Handle) {
    // The server doesn't know the rider's date, so the strip starts in the browser.
    let started = false;
    handle.queueTask(() => {
      board.addEventListener('change', () => handle.update(), {
        signal: handle.signal,
      });
      started = true;
      handle.update();
    });

    return () => {
      const waiting = !board.failed && (!board.library || board.asking);
      if (!started || board.page === 'library') return null;
      if (!board.days.length && !waiting) return null;
      const today = board.recs
        ? localDate(new Date(), board.recs.timeZone)
        : browserToday();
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
 * full-shortlist sheet, the question before deleting, and the toast (design/up/Prototype.dc.html).
 */
export const Overlays = clientEntry(
  '/assets/panel.js#Overlays',
  function Overlays(handle: Handle) {
    // What asked to delete, which gets the focus back if the answer was no.
    let asker: HTMLElement | null = null;
    const update = async () => {
      if (board.ask) asker ??= document.activeElement as HTMLElement | null;
      await handle.update();
      if (board.ask) return;
      if (asker?.isConnected && document.activeElement === document.body)
        asker.focus({ preventScroll: true });
      asker = null;
    };
    handle.queueTask(() => {
      board.addEventListener('change', update, { signal: handle.signal });
    });

    return () => {
      const { ask, library, pop, toast, recs } = board;
      const pill = !library
        ? !board.failed && 'Loading your routes…'
        : board.asking && !board.quiet && 'Checking the forecast…';
      const ranking = (id: string) =>
        recs?.rankings.find((r) => r.routeId === id) ??
        recs?.unranked.find((r) => r.routeId === id);
      return (
        <>
          {pill && (
            <div
              class={library ? 'checkpill glass' : 'checkpill glass late'}
              role="status"
            >
              {icon(LoaderCircle, 'spin')}
              {pill}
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
          {ask && question(ask)}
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
