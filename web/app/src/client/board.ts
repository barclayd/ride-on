import { addDays } from '@ride-on/core/format';
import type { NextWindow, NextWindows } from '@ride-on/core/types';
import { TypedEventTarget } from 'remix/component';
import {
  api,
  cachedLibrary,
  deleteRoute,
  get,
  keyOf,
  type Library,
  loadHeights,
  loadLastRidden,
  loadLibrary,
  loadProviders,
  type Provider,
  type Selection,
  without,
} from './library.ts';
import {
  applyPatch,
  isPaused,
  joinPatches,
  type Page,
  type Patch,
  pageOf,
  pathOf,
  rescores,
  scoringKey,
  type User,
} from './prefs.ts';
import { readSaved, saveAnswer, saveVisit } from './saved.ts';
import { handOver, keepSlot, routeSlots } from './slots.ts';
import { showOf } from './units.ts';
import {
  bestDay,
  browserToday,
  type DaySummary,
  dayParam,
  dayToShow,
  isDue,
  MAX,
  nothingFits,
  type PlanningWindow,
  type Recommendations,
  rankingOf,
  rideOf,
  shownDay,
} from './view.ts';
import { orUsual, type RideWindow, sameWindow } from './when.ts';

type Swap = { add: string; out: string };
type EventName =
  | 'change'
  | 'library'
  | 'shortlist'
  | 'hover'
  | 'select'
  | 'fit'
  | 'scrub'
  | 'tick';
const json = { 'Content-Type': 'application/json' };
const loadUser = () => get<{ user: User }>('/api/users/me');
/** One of the seven days there are forecasts for. An old link, or a tab left open past midnight, isn't. */
const inWeek = (day: string) => {
  const today = browserToday();
  return day >= today && day <= addDays(today, 6);
};
/** What the open ride needs an answer for. */
type RideAsk = {
  id: string;
  day: string;
  window: RideWindow;
  /** Its own week is the same whichever of its days is on show. */
  week: string;
  key: string;
};

/**
 * The signed-in screen's state: the library, the shortlist and its scores. The panel, its overlays and
 * the map all use this one instance (Bun puts it in a chunk they share). Events: `change` for any
 * change, `library` when there are other routes, `shortlist` when the map has to recolour, `hover` when a route is pointed at, `select` when a
 * route's detail opens or closes, `fit` when the map should move to it, `scrub` for a place on it, and `tick`
 * when a route is ticked for deleting.
 */
class Board extends TypedEventTarget<Record<EventName, Event>> {
  library: Library | null = null;
  /** The rider's profile, with any changes that are still being saved. */
  user: User | null = null;
  /** Paused: no forecasts and no scores, and every line is neutral (SPEC §7.5). */
  paused = false;
  /** A pause or a resume is on its way to the API. */
  pausing = false;
  /** Forecast providers, once Preferences has been open. */
  providers: Provider[] = [];
  /** The library couldn't load, and there's nothing saved to show instead. */
  failed = false;
  /** Shortlisted route ids, in the rider's order. */
  shortlist: string[] = [];
  /** Each shortlisted route's colour slot (client/slots.ts). */
  slots = new Map<string, number>();
  recs: Recommendations | null = null;
  /** The list's day: the rider's choice (`?day=`), or the best day once the forecast is in. */
  day: string | null = null;
  /** The day strip: today and the six days after it. */
  days: DaySummary[] = [];
  /** A recommendations request is in flight. */
  asking = false;
  /** That request only brings the scores on show up to date, so nothing says so. */
  quiet = false;
  /** The scores on show are from the last visit. */
  saved = false;
  /** Other times to ride, when nothing on the shortlist fits. */
  next: NextWindows | null = null;
  /** Shortlisted since the last answer, so they read "Checking the forecast…". */
  checking = new Set<string>();
  recsFailed = false;
  hovered: string | null = null;
  /** The route whose detail is open: `/routes/:id`. */
  selected: string | null = null;
  /** The preferences page that's open, `/preferences…`, or Edit Library, `/library`. */
  page: Page | null = null;
  /** The answer for the open ride's own day and window (SPEC §7.9), which can differ from the list's. */
  rideRecs: Recommendations | null = null;
  /** The open ride's own best score each day; empty until it's in. */
  week: DaySummary[] = [];
  /** The start its detail shows: 0 is the best, 1–3 the next ones. */
  departure = 0;
  /** The selected route's line shows its wind. */
  wind = false;
  /** A place on the selected route, as a fraction of its length, and where the rider is pointing at it. */
  scrub: { t: number; from: 'profile' | 'map' } | null = null;
  /** When each route was last ridden, once its detail has been open. */
  lastRidden = new Map<string, string | null>();
  /** The full-shortlist sheet: the route going in and the one picked to make way. */
  pop: Swap | null = null;
  /** The routes ticked in Edit Library. */
  ticked = new Set<string>();
  /** The routes the rider is being asked about deleting. */
  ask: string[] | null = null;
  /** They're on their way out of the API. */
  deleting = false;
  toast: { text: string; undo: (() => void) | null } | null = null;
  #version = 0;
  #loading: Promise<void> | null = null;
  /** The library and the rider are from the API, not from the last visit. */
  #fresh = false;
  /** The shortlist has changed on this page, so the list the page loaded with is out of date. */
  #edited = false;
  /** Riding times picked for this visit, instead of the ones in the rider's preferences. */
  #window: PlanningWindow | null = null;
  /** The rider chose the list's day, so it's in the list's URL. */
  #chosen = false;
  /** The day and window chosen for the open ride. Without one, it follows the list. */
  #own: { day: string | null; window?: RideWindow } = { day: null };
  /** What the open ride's answer is for. No key means it's from before a change. */
  #shown: { day: string; window: RideWindow; key: string | null } | null = null;
  /** Rides' own answers from this visit, and their weeks. */
  #answers = new Map<string, Recommendations>();
  #weeks = new Map<string, DaySummary[]>();
  #asks = new Set<string>();
  #rideMissed = false;
  #rideTimer: ReturnType<typeof setTimeout> | undefined;
  /** The day that couldn't be scored, for trying it again. */
  #missed: string | null = null;
  /** What the scores on show were for (`scoringKey`). */
  #scoredFor: string | null = null;
  #writes = Promise.resolve();
  /** Deleted on this page, for an answer that was already on its way with them in it. */
  #gone = new Set<string>();
  #queued = 0;
  #asked = 0;
  #toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** The scores an undo puts back, while they still hold. */
  #undoRecs: Recommendations | null = null;
  #profile = Promise.resolve();
  /** The profile's version on the server. */
  #saved = 0;
  /** Changes that haven't been sent yet. */
  #edits: Patch | null = null;
  #editTimer: ReturnType<typeof setTimeout> | undefined;
  /** Counts the changes that need new scores: made, saved, and in the scores on show. */
  #changes = { made: 0, saved: 0, scored: 0 };

  #emit(...types: EventName[]) {
    for (const type of types) this.dispatchEvent(new Event(type));
  }

  name(id: string) {
    return this.library?.routes.find((route) => route.id === id)?.name ?? '';
  }

  /** The scores on show are for another day or older preferences, and the new ones are on their way. */
  get stale() {
    return (
      !!this.recs &&
      (this.#changes.scored < this.#changes.made ||
        (this.asking && shownDay(this.recs) !== this.day))
    );
  }

  get units() {
    return showOf(this.user?.settings, navigator.language);
  }

  /** The selected route's ride at the start on show. */
  get ride() {
    return this.selected
      ? rideOf(this.rideRecs, this.selected, this.departure)
      : undefined;
  }

  get rideDay() {
    const { day } = this.#own;
    return day && inWeek(day) ? day : this.day;
  }

  get rideWindow(): RideWindow {
    const { window } = this.#own;
    return window === undefined ? this.#window : window;
  }

  get rideAsking() {
    const key = this.#rideAsk()?.key;
    return (key !== undefined && this.#asks.has(key)) || this.asking;
  }

  /** The ride on show is for another day or window, and the one that was asked for is on its way. */
  get rideStale() {
    return !!this.rideRecs && this.#shown?.key !== this.#rideAsk()?.key;
  }

  get rideFailed() {
    return !this.rideAsking && (this.#rideMissed || this.recsFailed);
  }

  /** The list's pick, while the open ride is on the list's day and window. */
  get ridePick() {
    const ask = this.#rideAsk();
    return (ask && this.#fromList(ask)?.recommendation) ?? null;
  }

  /**
   * Loads the library once, then scores the shortlist. The last visit shows until the API answers, and
   * this resolves once it does, or once there's no last visit to show.
   */
  load() {
    if (!this.#loading) {
      // On a ride's page it's the ride's day, and the list keeps to the best one.
      if (!location.pathname.startsWith('/routes/')) {
        this.day = dayParam(location.search);
        this.#chosen = !!this.day;
      }
      addEventListener('popstate', () => this.#restore());
      // Leaving the page doesn't lose the last change, and a pause can end while it's in the background.
      addEventListener('pagehide', () => this.#sendEdits());
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.#return();
      });
      const answer = this.#fetch();
      this.#loading = this.#recall().then(() => this.#settle(answer));
    }
    return this.#loading;
  }

  /** The API's library and rider, or null. */
  #fetch(): Promise<[Library, { user: User }] | null> {
    return Promise.all([loadLibrary(), loadUser()]).catch((error) => {
      console.warn('Ride On: no library', error);
      return null;
    });
  }

  /** Shows the last visit, if it was this rider's. */
  async #recall() {
    const userId =
      document.querySelector<HTMLElement>('[data-user]')?.dataset.user;
    if (!userId) return;
    const kept = await readSaved(userId, browserToday(), this.day).catch(
      () => null,
    );
    if (!kept) return;
    const { visit, answer } = kept;
    const library = await cachedLibrary(visit.routes, {
      version: visit.version,
      routeIds: visit.shortlist,
    });
    this.day ??= kept.day;
    this.days = visit.days;
    this.#setLibrary(library);
    this.#setRider(visit.user);
    if (answer && !this.paused && answer.key === this.#key()) {
      this.recs = answer.recs;
      this.saved = true;
      this.#scoredFor = answer.key;
    } else this.asking = !this.paused && this.shortlist.length > 0;
    this.#openLinked();
  }

  /** Puts the API's library in place of the last visit's. Not awaited by `load`, so the map can start. */
  #settle(answer: Promise<[Library, { user: User }] | null>) {
    answer.then((found) => {
      if (!found) {
        this.asking = false;
        this.failed = !this.library;
        this.recsFailed = !!this.library;
        this.#emit('change');
        return;
      }
      const [library, { user }] = found;
      const first = !this.library;
      this.#fresh = true;
      this.failed = false;
      this.#setLibrary(
        this.#edited ? { ...library, shortlist: this.shortlist } : library,
      );
      if (user.version >= this.#saved) this.#setRider(user);
      // A route saved since the last visit is only in the API's library.
      if (first || (!this.selected && !this.page && location.pathname !== '/'))
        this.#openLinked();
      else if (this.selected && !this.name(this.selected)) this.close();
      this.#refresh();
      this.#keep();
    });
  }

  #setLibrary(found: Library) {
    const before = this.shortlist.join();
    const library = without(found, this.#gone);
    // Heights that arrived while the library was loading stay.
    if (this.library)
      for (const [id, heights] of this.library.heights)
        if (!library.heights.has(id)) library.heights.set(id, heights);
    this.library = library;
    this.ticked = new Set([...this.ticked].filter((id) => this.name(id)));
    const ask = this.ask?.filter((id) => this.name(id));
    this.ask = ask?.length ? ask : null;
    if (!this.#edited) this.#version = library.version;
    this.#emit('library');
    if (before !== library.shortlist.join())
      this.#setShortlist(library.shortlist);
  }

  #setRider(user: User) {
    this.#saved = user.version;
    this.user = this.#edits ? applyPatch(user, this.#edits) : user;
    const paused = isPaused(this.user, new Date());
    if (paused === this.paused) return;
    this.paused = paused;
    this.#setShortlist(this.shortlist);
  }

  /** Opens what the URL links to. A route that isn't in the API's library shows the list, so the URL says so too. */
  #openLinked() {
    const { id, page } = this.#linked();
    if (this.#fresh && !id && !page && location.pathname !== '/')
      history.replaceState(null, '', this.#url('/'));
    const day = id ? dayParam(location.search) : null;
    const past = day !== null && !inWeek(day);
    if (past) {
      const url = new URL(location.href);
      url.searchParams.delete('day');
      history.replaceState(history.state, '', url);
    }
    this.#open(id, page, past ? null : day);
  }

  /** What new scores would be for. */
  #key() {
    const routes = new Map(
      this.library?.routes.map((route) => [route.id, keyOf(route)]),
    );
    return this.user
      ? scoringKey(
          this.user,
          this.shortlist.map((id) => routes.get(id) ?? id),
        )
      : null;
  }

  /** Asks for new scores when the ones on show are for something else, or the forecast has moved on. */
  #refresh() {
    const same = !!this.recs && this.#scoredFor === this.#key();
    if (!this.recs || !same || isDue(this.recs, new Date()))
      this.#recommend(same);
    else {
      this.#showRide();
      this.#askRide();
      this.#emit('change');
    }
  }

  /** Back to this tab: a pause may have ended, routes may have been saved, or the forecast moved on. */
  #return() {
    if (!this.#fresh) return;
    if (!this.library?.routes.length) {
      this.#settle(this.#fetch());
      return;
    }
    const { paused } = this;
    this.#checkPause();
    const idle = !this.asking && this.#changes.made === this.#changes.scored;
    if (paused === this.paused && !paused && idle && this.recs) this.#refresh();
  }

  /** Try Again: the library if that's what failed, or else the day that did. */
  retry() {
    this.#askRide();
    if (this.asking || (this.selected && !this.recsFailed)) return;
    if (!this.#fresh) {
      this.failed = false;
      this.asking = !!this.library;
      this.#emit('change');
      this.#settle(this.#fetch());
      return;
    }
    if (this.#missed)
      this.#show(this.#missed, this.#missed !== bestDay(this.days));
    this.#recommend();
  }

  /** Keeps this visit for the next one. */
  #keep() {
    const { library, user, shortlist, days } = this;
    if (!library || !user || !this.#fresh) return;
    saveVisit({
      user,
      routes: library.routes,
      shortlist,
      version: this.#version,
      days,
    }).catch(() => {});
  }

  /** What the URL opens: a route, if it's in the library, a preferences page, or Edit Library if it has any. */
  #linked() {
    const id = location.pathname.match(/^\/routes\/([^/]+)/)?.[1];
    const page = pageOf(location.pathname);
    return {
      id: this.library?.routes.find((route) => route.id === id)?.id ?? null,
      page: page === 'library' && !this.library?.routes.length ? null : page,
    };
  }

  /** Back and Forward (SPEC §4): the entry's own route and day. Its hash holds its camera. */
  #restore() {
    if (!this.library) return;
    this.#openLinked();
    if (location.hash.length < 2) this.#emit('fit');
    // A ride's entry has the ride's day, so the list stays on its own.
    if (this.selected) return;
    const chosen = dayParam(location.search);
    this.#chosen = !!chosen;
    const day = chosen ?? bestDay(this.days) ?? null;
    if (day === this.day) return;
    this.day = day;
    this.#recommend();
  }

  /** This page's address at another path, with the list's own day. */
  #url(path: string) {
    const url = new URL(location.href);
    url.pathname = path;
    if (this.#chosen && this.day) url.searchParams.set('day', this.day);
    else url.searchParams.delete('day');
    return url;
  }

  /** A new entry in the browser's history, on the list's day and with the same camera. */
  #go(path: string) {
    // Remix's runtime marks the page it loaded, and would load it again on the way back. Replacing the
    // entry with itself drops the mark.
    history.replaceState(history.state, '', location.href);
    history.pushState(null, '', this.#url(path));
  }

  #open(
    id: string | null,
    page: Page | null = null,
    day: string | null = null,
  ) {
    this.selected = id;
    this.page = page;
    this.#own = { day };
    this.#rideMissed = false;
    this.rideRecs = null;
    this.week = [];
    this.#shown = null;
    this.#showRide();
    this.departure = 0;
    this.wind = false;
    this.scrub = null;
    this.pop = null;
    this.ask = null;
    this.ticked = new Set();
    this.hovered = null;
    this.#emit('hover', 'select', 'change');
    if (page && page !== 'library' && !this.providers.length)
      loadProviders().then(
        (providers) => {
          this.providers = providers;
          this.#emit('change');
        },
        (error) => console.warn('Ride On: no forecast providers', error),
      );
    this.#askRide();
    const route = this.library?.routes.find((r) => r.id === id);
    if (!route || !this.library) return;
    const { heights } = this.library;
    // Asked for again after a route had none, as it may have some by now.
    if (!heights.get(route.id))
      loadHeights(route)
        .catch((error) => {
          console.warn('Ride On: no elevation', error);
          return null;
        })
        .then((found) => {
          heights.set(route.id, found);
          this.#emit('change');
        });
    if (!this.lastRidden.has(route.id))
      loadLastRidden(route.id).then(
        (date) => {
          this.lastRidden.set(route.id, date);
          this.#emit('change');
        },
        (error) => console.warn('Ride On: no ride history', error),
      );
  }

  /** Opens a route's detail. */
  select(id: string) {
    if (id === this.selected) return;
    this.#go(`/routes/${id}`);
    this.#open(id);
    this.#emit('fit');
  }

  /** Opens a preferences page or Edit Library. The map stays where it is. */
  openPage(page: Page) {
    if (page === this.page) return;
    this.#go(pathOf(page));
    this.#open(null, page);
  }

  /** Back to the list. */
  close() {
    const fit = !!this.selected;
    if (!fit && !this.page) return;
    this.#go('/');
    this.#open(null);
    if (fit) this.#emit('fit');
  }

  /**
   * Changes preferences: they show at once, and save a moment after the last change. Only the changed
   * fields are sent, so after a 409 they go on top of the newer profile.
   */
  edit(patch: Patch) {
    if (!this.user) return;
    this.user = applyPatch(this.user, patch);
    this.#edits = this.#edits ? joinPatches(this.#edits, patch) : patch;
    if (patch.planning) this.#window = null;
    if (rescores(patch)) {
      this.#changes.made++;
      this.#undoRecs = null;
    }
    this.#emit('change');
    clearTimeout(this.#editTimer);
    this.#editTimer = setTimeout(() => this.#sendEdits(), 600);
  }

  /** One write at a time, so each has the version the last one made. */
  #sendEdits() {
    clearTimeout(this.#editTimer);
    this.#profile = this.#profile.then(async () => {
      const patch = this.#edits;
      if (!patch) return;
      this.#edits = null;
      const { made } = this.#changes;
      try {
        this.#setUser(await this.#saveUser(patch));
      } catch (error) {
        console.warn('Ride On: preferences not saved', error);
        this.#showToast("Couldn't save your preferences");
        const found = await loadUser().catch(() => null);
        if (found) this.#setUser(found.user);
      }
      if (made === this.#changes.saved) return;
      this.#changes.saved = made;
      // A newer change asks for its own scores once it's saved.
      if (made === this.#changes.made) this.#recommend();
    });
  }

  async #saveUser(patch: Patch) {
    const send = () =>
      api('/api/users/me', {
        method: 'PATCH',
        headers: json,
        body: JSON.stringify({ expectedVersion: this.#saved, settings: patch }),
        keepalive: true,
      });
    let response = await send();
    if (response.status === 409) {
      this.#saved = (await loadUser()).user.version;
      response = await send();
    }
    if (!response.ok) throw new Error(`users/me answered ${response.status}`);
    return ((await response.json()) as { user: User }).user;
  }

  #setUser(user: User) {
    this.#saved = user.version;
    this.user = this.#edits ? applyPatch(user, this.#edits) : user;
    this.#emit('change');
    this.#keep();
  }

  /** Pauses until a date, or until the rider resumes. */
  pause(until: string | null) {
    this.#setPause({
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ until }),
    });
  }

  resume() {
    this.#setPause({ method: 'DELETE' });
  }

  /** Waits for the API's answer: only it knows when the pause ends. */
  #setPause(init: RequestInit) {
    if (this.pausing) return;
    this.pausing = true;
    this.#emit('change');
    this.#sendEdits();
    this.#profile = this.#profile.then(async () => {
      try {
        const response = await api('/api/users/me/pause', init);
        if (!response.ok)
          throw new Error(`users/me/pause answered ${response.status}`);
        this.#setUser(((await response.json()) as { user: User }).user);
      } catch (error) {
        console.warn('Ride On: pause not saved', error);
        this.#showToast(
          "Couldn't save that. Check your connection and try again.",
        );
      }
      this.pausing = false;
      this.#checkPause();
      this.#emit('change');
    });
  }

  /** Pausing clears the scores and the lines' colours. Resuming asks for both again. */
  #checkPause() {
    const paused = isPaused(this.user, new Date());
    if (paused === this.paused) return;
    this.paused = paused;
    this.#undoRecs = null;
    this.#setShortlist(this.shortlist);
    this.#recommend();
  }

  depart(departure: number) {
    this.departure = departure;
    this.#emit('change');
  }

  showWind(wind: boolean) {
    this.wind = wind;
    this.#emit('change');
  }

  /** Points at a place on the selected route, from its profile or its line on the map. */
  scrubTo(t: number, from: 'profile' | 'map') {
    this.scrub = { t, from };
    this.#emit('scrub');
  }

  /** Each only clears its own, so leaving one never wipes the other's. */
  scrubEnd(from: 'profile' | 'map') {
    if (this.scrub?.from !== from) return;
    this.scrub = null;
    this.#emit('scrub');
  }

  #setShortlist(ids: string[]) {
    this.shortlist = ids;
    this.slots = this.paused ? new Map() : routeSlots(ids);
    this.#emit('shortlist');
  }

  /**
   * Shows the change at once, then saves it. `edit` applies it to a list, so after a 409 it can be
   * applied again to the newer list on the server. `recs`, from an undo, restores the scores the
   * old list had instead of asking again, unless the day has changed since.
   */
  #commit(edit: (ids: string[]) => string[], recs?: Recommendations | null) {
    const before = new Set(this.shortlist);
    this.#edited = true;
    this.#setShortlist(edit(this.shortlist));
    if (!recs || shownDay(recs) !== this.day) {
      for (const id of this.shortlist)
        if (!before.has(id)) this.checking.add(id);
      this.#recommend();
    } else {
      this.#asked++;
      this.asking = false;
      this.#take(recs, this.#key());
      this.#emit('change');
    }
    this.#queued++;
    this.#writes = this.#writes
      .then(() => this.#save(edit))
      .then(
        (saved) => {
          // A newer list from the server (another device) wins once nothing else is queued.
          if (--this.#queued) return;
          if (saved.join() === this.shortlist.join()) return this.#keep();
          const ids = new Set(this.library?.routes.map((route) => route.id));
          this.#setShortlist(saved.filter((id) => ids.has(id)));
          this.#recommend();
        },
        async (error) => {
          this.#queued--;
          console.warn('Ride On: shortlist not saved', error);
          this.#showToast("Couldn't save your shortlist");
          const { selection } = await get<{ selection: Selection }>(
            '/api/route-selection',
          ).catch(() => ({ selection: null }));
          if (!selection || this.#queued) return;
          this.#version = selection.version;
          this.#setShortlist(selection.routeIds);
          this.#recommend();
        },
      );
  }

  async #save(edit: (ids: string[]) => string[]) {
    const put = (routeIds: string[]) =>
      api('/api/route-selection', {
        method: 'PUT',
        headers: json,
        body: JSON.stringify({ expectedVersion: this.#version, routeIds }),
      });
    let response = await put(this.shortlist);
    if (response.status === 409) {
      const { selection } = await get<{ selection: Selection }>(
        '/api/route-selection',
      );
      this.#version = selection.version;
      response = await put(edit(selection.routeIds));
    }
    if (!response.ok)
      throw new Error(`route-selection answered ${response.status}`);
    const { selection } = (await response.json()) as { selection: Selection };
    this.#version = selection.version;
    return selection.routeIds;
  }

  async #post<T>(path: string, body: unknown) {
    const response = await api(path, {
      method: 'POST',
      headers: json,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const { error } = (await response.json().catch(() => ({}))) as {
        error?: { code?: string };
      };
      throw new Error(`${path} answered ${response.status}`, {
        cause: error?.code,
      });
    }
    return (await response.json()) as T;
  }

  /**
   * The rides from `start` to `end`, and the seven days for their strip. `displayOnly`: a ride tracked on
   * the phone would keep its own time whatever day is asked for, and lose what the phone compares it with.
   */
  #ask(
    routeIds: string[],
    start: string,
    end: string,
    window: RideWindow = this.#window,
  ) {
    return this.#post<Recommendations>('/api/recommendations', {
      routeIds,
      days: { kind: 'range', start, end },
      previewDays: 7,
      ...(window && { riding: { window } }),
      displayOnly: true,
    });
  }

  /** Other times that would work, when no ride fits. The page says nothing fits either way. */
  async #askNext(routeIds: string[], date: string) {
    const window = this.#window ?? this.user?.settings.planning.window;
    if (!window) return null;
    return this.#post<NextWindows>('/api/recommendations/next-windows', {
      routeIds,
      after: { date, window },
    }).catch((error) => {
      console.warn('Ride On: no other times', error);
      return null;
    });
  }

  /**
   * Scores the current shortlist on the day on show. Only the latest answer counts. Without a day, the
   * first answer only finds the best one: a week's answer ranks each route once, on its own best day, so
   * the list needs a second. A `quiet` one moves to the new best day, unless the rider chose this one or
   * has a route open. `again` is the second try, after another device deleted one of the routes.
   */
  async #recommend(quiet = false, again = false): Promise<void> {
    const asked = ++this.#asked;
    const routeIds = [...this.shortlist];
    const { made, saved } = this.#changes;
    const key = made === saved ? this.#key() : null;
    this.quiet = quiet;
    if (!routeIds.length || this.paused) {
      this.#changes.scored = saved;
      this.asking = false;
      this.recs = null;
      this.recsFailed = false;
      this.next = null;
      this.days = [];
      this.checking.clear();
      this.#showRide();
      this.#emit('change');
      return;
    }
    this.asking = true;
    this.#showRide();
    this.#askRide();
    this.#emit('change');
    try {
      const today = browserToday();
      const last = addDays(today, 6);
      // An old link, or a tab left open past midnight, asks for the week again.
      const day = this.day && inWeek(this.day) ? this.day : null;
      let recs = await this.#ask(routeIds, day ?? today, day ?? last);
      if (asked !== this.#asked) return;
      const move = quiet && !this.selected && !this.#chosen;
      const show = dayToShow(recs.days, move ? null : day);
      if (show && show !== day) {
        this.days = recs.days;
        this.#show(show, false);
        this.#showRide();
        this.#askRide();
        this.#emit('change');
        recs = await this.#ask(routeIds, show, show);
        if (asked !== this.#asked) return;
      }
      const next = nothingFits(recs, routeIds)
        ? await this.#askNext(routeIds, today)
        : null;
      if (asked !== this.#asked) return;
      this.#take(recs, key, next);
      this.#askRide();
      this.#changes.scored = saved;
      this.#keep();
      const shown = shownDay(recs);
      if (key && shown && !this.#window)
        saveAnswer(shown, { key, recs }, today).catch(() => {});
    } catch (error) {
      if (asked !== this.#asked) return;
      if (!again && (error as Error).cause === 'ROUTE_NOT_FOUND') {
        const found = await this.#catchUp();
        if (asked !== this.#asked) return;
        if (found) return this.#recommend(quiet, true);
      }
      console.warn('Ride On: no recommendations', error);
      this.recsFailed = true;
      this.#missed = this.day;
      // The list still shows the last day's rides, so the strip goes back to it.
      const last = shownDay(this.recs);
      this.#changes.scored = saved;
      if (last && last !== this.day)
        this.#show(last, last !== bestDay(this.days));
      this.#showRide();
      // The list says so itself, with a way to try again.
      if (this.selected || this.page)
        this.#showToast("Couldn't check the forecast");
    }
    this.asking = false;
    this.#emit('change');
  }

  /** Another device deleted a route, so the library and the shortlist are fetched again. */
  async #catchUp() {
    await this.#writes;
    const library = await loadLibrary().catch(() => null);
    if (!library) return false;
    this.#adopt(library, library);
    if (this.selected && !this.name(this.selected)) this.close();
    return true;
  }

  /** Shows a newer library, with the API's shortlist unless this page has changed its own since. */
  #adopt(
    library: Library,
    selection: { version: number; shortlist: string[] },
  ) {
    const ours = this.#queued > 0 || selection.version < this.#version;
    if (!ours) this.#version = selection.version;
    const there = new Set(library.routes.map((route) => route.id));
    this.#setLibrary({
      ...library,
      version: this.#version,
      shortlist: (ours ? this.shortlist : selection.shortlist).filter((id) =>
        there.has(id),
      ),
    });
  }

  /** Puts new scores on show. */
  #take(
    recs: Recommendations,
    key: string | null,
    next: NextWindows | null = null,
  ) {
    this.recs = recs;
    this.days = recs.days;
    this.next = next;
    this.saved = false;
    this.recsFailed = false;
    this.#missed = null;
    this.#scoredFor = key;
    this.checking.clear();
    this.#showRide();
  }

  /**
   * A chosen day goes in the URL (SPEC §4). The best day doesn't: `/` always means the best day. An open
   * ride's URL has the ride's own day.
   */
  #show(day: string, chosen: boolean) {
    this.day = day;
    this.#chosen = chosen;
    if (this.selected) return;
    const url = this.#url(location.pathname);
    if (url.href !== location.href)
      history.replaceState(history.state, '', url);
  }

  /** What the open ride needs: nothing off the shortlist, while paused, or before there's a day. */
  #rideAsk(): RideAsk | null {
    const { selected: id, user, rideDay: day } = this;
    const route = this.library?.routes.find((r) => r.id === id);
    if (!route || !user || !day || this.paused) return null;
    if (!this.shortlist.includes(route.id)) return null;
    const window = orUsual(this.rideWindow, user.settings.planning.window);
    const scoring = scoringKey(user, [keyOf(route)]);
    return {
      id: route.id,
      day,
      window,
      week: JSON.stringify([scoring, window]),
      key: JSON.stringify([scoring, window, day]),
    };
  }

  /** The list's answer, if it has this ride on this day, in this window. */
  #fromList({ id, day, window }: RideAsk) {
    const { recs, user } = this;
    if (!recs || !user || shownDay(recs) !== day || !rankingOf(recs, id))
      return null;
    const usual = user.settings.planning.window;
    return sameWindow(orUsual(recs.riding?.window ?? null, usual), window)
      ? recs
      : null;
  }

  /**
   * Shows the open ride's day and window from the answers there are: its own, or the list's, which has
   * everything but the ride's week. Without either, the last one stays until the new one is in.
   */
  #showRide() {
    const ask = this.#rideAsk();
    if (!ask) {
      this.rideRecs = null;
      this.week = [];
      this.#shown = null;
      return;
    }
    const own = this.#answers.get(ask.key);
    const list = this.#fromList(ask);
    const listed = list && !(own && own.generatedAt >= list.generatedAt);
    const recs = listed ? list : own;
    const week = this.#weeks.get(ask.week);
    if (week || recs) this.week = week ?? [];
    if (!recs) return;
    // The start on show stays while its ride is still the same one.
    const start = this.ride?.departureAt;
    this.rideRecs = recs;
    this.#rideMissed = false;
    this.#shown = {
      day: ask.day,
      window: this.rideWindow,
      key: listed && this.#scoredFor !== this.#key() ? null : ask.key,
    };
    if (this.ride?.departureAt !== start) this.departure = 0;
  }

  /** Asks for the open ride's day, window and week, unless this visit already has them. */
  async #askRide() {
    clearTimeout(this.#rideTimer);
    const ask = this.#rideAsk();
    const unsaved = this.#changes.made !== this.#changes.saved;
    if (!ask || !this.#fresh || unsaved || !inWeek(ask.day)) return;
    const held = this.#answers.get(ask.key);
    if (this.#asks.has(ask.key) || (held && !isDue(held, new Date()))) return;
    this.#asks.add(ask.key);
    this.#rideMissed = false;
    this.#emit('change');
    const current = () => this.#rideAsk()?.key === ask.key;
    try {
      const { id, day, window } = ask;
      const recs = await this.#ask([id], day, day, window);
      this.#answers.set(ask.key, recs);
      this.#weeks.set(ask.week, recs.days);
      if (current()) this.#showRide();
    } catch (error) {
      console.warn('Ride On: no answer for this ride', error);
      if (
        (error as Error).cause === 'ROUTE_NOT_FOUND' &&
        (await this.#catchUp())
      )
        this.#refresh();
      if (current()) this.#missRide();
    }
    this.#asks.delete(ask.key);
    this.#emit('change');
  }

  /** The ride goes back to the day and window it still has an answer for, or offers another try. */
  #missRide() {
    if (!this.#shown) {
      this.#rideMissed = true;
      return;
    }
    const { day, window } = this.#shown;
    if (day !== this.rideDay) this.#setRideDay(day);
    this.#own.window = window;
    this.#shown.key = this.#rideAsk()?.key ?? null;
    this.#showToast("Couldn't check the forecast");
  }

  #setRideDay(day: string) {
    this.#own.day = day;
    const url = new URL(location.href);
    url.searchParams.set('day', day);
    history.replaceState(history.state, '', url);
  }

  /** Another day for the open ride. The list stays on its own (SPEC §7.9). */
  chooseRideDay(day: string) {
    if (day === this.rideDay) return;
    this.#setRideDay(day);
    this.#showRide();
    this.#emit('change');
    this.#askRide();
  }

  /** Another window for the open ride. Its own times wait a moment, as they change a step at a time. */
  chooseRideWindow(window: RideWindow) {
    this.#own.window = window;
    this.#showRide();
    this.#emit('change');
    clearTimeout(this.#rideTimer);
    this.#rideTimer = setTimeout(
      () => this.#askRide(),
      window === null || window === 'daylight' ? 0 : 500,
    );
  }

  /** Choosing the same day again only asks again after a failure. */
  chooseDay(day: string) {
    if (day === this.day && (!this.recsFailed || this.asking)) return;
    this.#show(day, true);
    this.#recommend();
  }

  /** Scores another day and other riding times for this visit. The rider's preferences stay as they are. */
  chooseWindow(kind: NextWindow['kind']) {
    const found = this.next?.windows.find((w) => w.kind === kind);
    if (!found || this.asking) return;
    this.#window = found.window;
    this.#show(found.date, true);
    this.#recommend();
  }

  /** Adds a library route; with a full shortlist, asks which route makes way. */
  add(id: string) {
    if (this.shortlist.includes(id)) return;
    if (this.shortlist.length < MAX) {
      this.#commit((ids) =>
        ids.includes(id) || ids.length >= MAX ? ids : [...ids, id],
      );
      return;
    }
    this.ask = null;
    this.pop = { add: id, out: this.#lowest() };
    this.#emit('change');
  }

  /** The suggestion to swap out: a route without a score, or else the lowest score. */
  #lowest() {
    const score = (id: string) =>
      this.recs?.rankings.find((r) => r.routeId === id)?.best?.score ??
      -Infinity;
    return this.shortlist.reduce((low, id) =>
      score(id) < score(low) ? id : low,
    );
  }

  choose(out: string) {
    if (!this.pop) return;
    this.pop = { ...this.pop, out };
    this.#emit('change');
  }

  cancel() {
    this.pop = null;
    this.#emit('change');
  }

  /** The incoming route takes the outgoing route's place and colour. */
  swap() {
    if (!this.pop) return;
    const { add, out } = this.pop;
    this.#undoRecs = this.recs;
    this.pop = null;
    handOver(out, add);
    this.#commit((ids) =>
      ids.includes(add) ? ids : ids.map((id) => (id === out ? add : id)),
    );
    this.#showToast(`${this.name(out)} moved to your library`, () => {
      handOver(add, out);
      this.#commit(
        (ids) =>
          ids.includes(out) ? ids : ids.map((id) => (id === add ? out : id)),
        this.#undoRecs,
      );
    });
  }

  /** Takes a route off the shortlist and goes back to the list. Undo puts it where it was. */
  remove(id: string) {
    const at = this.shortlist.indexOf(id);
    if (at < 0) return;
    this.#undoRecs = this.recs;
    const slot = this.slots.get(id);
    this.close();
    this.#commit((ids) => ids.filter((other) => other !== id));
    this.#showToast(`Removed ${this.name(id)}`, () => {
      if (slot !== undefined) keepSlot(id, slot);
      this.#commit(
        (ids) =>
          ids.includes(id) || ids.length >= MAX
            ? ids
            : ids.toSpliced(at, 0, id),
        this.#undoRecs,
      );
    });
  }

  /** Ticks or unticks a route in Edit Library, from its row or its line. */
  tick(id: string) {
    if (this.ask) return;
    const ticked = new Set(this.ticked);
    if (!ticked.delete(id)) ticked.add(id);
    this.ticked = ticked;
    this.#emit('tick', 'change');
  }

  askDelete(ids: string[]) {
    if (this.deleting || !ids.length) return;
    this.pop = null;
    this.ask = ids;
    this.#emit('change');
  }

  cancelAsk() {
    if (this.deleting) return;
    this.ask = null;
    this.#emit('change');
  }

  /**
   * Deletes the routes in question. There's no undo, so nothing changes until the API says they're gone
   * (SPEC §7.10). Changes to the shortlist go first, as one that names a deleted route is refused.
   */
  deleteAsked() {
    const ids = this.ask;
    if (!ids || this.deleting) return;
    this.deleting = true;
    // An undo could put back a route that's going.
    this.toast = null;
    this.#emit('change');
    this.#writes = this.#writes.then(async () => {
      const name = this.name(ids[0] ?? '');
      const waiting = [...ids];
      const gone: string[] = [];
      const next = async () => {
        for (let id = waiting.shift(); id; id = waiting.shift())
          try {
            await deleteRoute(id);
            gone.push(id);
          } catch (error) {
            console.warn('Ride On: route not deleted', error);
          }
      };
      await Promise.all(Array.from({ length: 6 }, next));
      if (gone.length) await this.#drop(gone);
      this.deleting = false;
      this.ask = null;
      const left = ids.length - gone.length;
      this.#showToast(
        left
          ? `Couldn't delete ${left} route${left === 1 ? '' : 's'}. Try again.`
          : `Deleted ${ids.length === 1 ? name : `${ids.length} routes`}`,
      );
    });
  }

  /** Takes deleted routes off the page, and leaves a view that was about them. */
  async #drop(ids: string[]) {
    const { selection } = await get<{ selection: Selection }>(
      '/api/route-selection',
    ).catch(() => ({ selection: null }));
    if (!this.library) return;
    for (const id of ids) this.#gone.add(id);
    const before = this.shortlist.join();
    this.#adopt(this.library, {
      version: selection?.version ?? this.#version,
      shortlist: selection?.routeIds ?? this.shortlist,
    });
    const done = this.selected
      ? !this.name(this.selected)
      : this.page === 'library' && !this.ticked.size;
    if (done) this.close();
    if (this.shortlist.join() !== before) this.#recommend();
    this.#keep();
  }

  undo() {
    const undo = this.toast?.undo;
    this.toast = null;
    undo?.();
  }

  /** A route's GPX file, or null after saying it couldn't be fetched. */
  async gpx(id: string) {
    try {
      const response = await api(`/api/routes/${id}/gpx`);
      if (!response.ok) throw new Error(`gpx answered ${response.status}`);
      return await response.blob();
    } catch (error) {
      console.warn('Ride On: no GPX', error);
      this.#showToast("Couldn't download the GPX file");
      return null;
    }
  }

  #showToast(text: string, undo: (() => void) | null = null) {
    clearTimeout(this.#toastTimer);
    this.toast = { text, undo };
    this.#emit('change');
    this.#toastTimer = setTimeout(() => {
      this.toast = null;
      this.#emit('change');
    }, 5000);
  }

  hover(id: string | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    this.#emit('hover', 'change');
  }
}

export const board = new Board();
