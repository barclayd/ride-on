import { addDays } from '@ride-on/core/format';
import { TypedEventTarget } from 'remix/component';
import {
  api,
  get,
  type Library,
  loadHeights,
  loadLastRidden,
  loadLibrary,
  loadProviders,
  type Provider,
  type Selection,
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
  type User,
} from './prefs.ts';
import { handOver, keepSlot, routeSlots } from './slots.ts';
import { showOf } from './units.ts';
import {
  bestDay,
  browserToday,
  type DaySummary,
  dayParam,
  dayToShow,
  MAX,
  type Recommendations,
  rideOf,
  shownDay,
} from './view.ts';

type Swap = { add: string; out: string };
type EventName = 'change' | 'shortlist' | 'hover' | 'select' | 'fit' | 'scrub';
const json = { 'Content-Type': 'application/json' };
const loadUser = () => get<{ user: User }>('/api/users/me');

/**
 * The signed-in screen's state: the library, the shortlist and its scores. The panel, its overlays and
 * the map all use this one instance (Bun puts it in a chunk they share). Events: `change` for any
 * change, `shortlist` when the map has to recolour, `hover` when a route is pointed at, `select` when a
 * route's detail opens or closes, `fit` when the map should move to it, and `scrub` for a place on it.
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
  failed = false;
  /** Shortlisted route ids, in the rider's order. */
  shortlist: string[] = [];
  /** Each shortlisted route's colour slot (client/slots.ts). */
  slots = new Map<string, number>();
  recs: Recommendations | null = null;
  /** The day on show: the rider's choice (`?day=`), or the best day once the forecast is in. */
  day: string | null = null;
  /** The day strip: today and the six days after it. */
  days: DaySummary[] = [];
  /** A recommendations request is in flight. */
  asking = false;
  /** Shortlisted since the last answer, so they read "Checking the forecast…". */
  checking = new Set<string>();
  recsFailed = false;
  hovered: string | null = null;
  /** The route whose detail is open: `/routes/:id`. */
  selected: string | null = null;
  /** The preferences page that's open: `/preferences…`. */
  page: Page | null = null;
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
  toast: { text: string; undo: (() => void) | null } | null = null;
  #version = 0;
  #loading: Promise<Library | null> | null = null;
  #writes = Promise.resolve();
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
      ? rideOf(this.recs, this.selected, this.departure)
      : undefined;
  }

  /** Loads the library once, then scores the shortlist. */
  load() {
    if (!this.#loading) {
      this.day = dayParam(location.search);
      addEventListener('popstate', () => this.#restore());
      // Leaving the page doesn't lose the last change, and a pause can end while it's in the background.
      addEventListener('pagehide', () => this.#sendEdits());
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.#checkPause();
      });
    }
    this.#loading ??= Promise.all([loadLibrary(), loadUser()]).then(
      ([library, { user }]) => {
        this.library = library;
        this.#version = library.version;
        this.user = user;
        this.#saved = user.version;
        this.paused = isPaused(user, new Date());
        this.#setShortlist(library.shortlist);
        const { id, page } = this.#linked();
        // A link to a route that isn't here shows the list, so the URL says so too.
        if (!id && !page && location.pathname !== '/')
          history.replaceState(null, '', `/${location.search}${location.hash}`);
        this.#open(id, page);
        this.#recommend();
        return library;
      },
      (error) => {
        console.warn('Ride On: no library', error);
        this.failed = true;
        this.#emit('change');
        return null;
      },
    );
    return this.#loading;
  }

  /** What the URL opens: a route, if it's in the library, or a preferences page. */
  #linked() {
    const id = location.pathname.match(/^\/routes\/([^/]+)/)?.[1];
    return {
      id: this.library?.routes.find((route) => route.id === id)?.id ?? null,
      page: pageOf(location.pathname),
    };
  }

  /** Back and Forward (SPEC §4): the entry's own route and day. Its hash holds its camera. */
  #restore() {
    if (!this.library) return;
    const { id, page } = this.#linked();
    this.#open(id, page);
    if (location.hash.length < 2) this.#emit('fit');
    const day = dayParam(location.search) ?? bestDay(this.days) ?? null;
    if (day === this.day) return;
    this.day = day;
    this.#recommend();
  }

  /** A new entry in the browser's history, on the same day and with the same camera. */
  #go(path: string) {
    // Remix's runtime marks the page it loaded, and would load it again on the way back. Replacing the
    // entry with itself drops the mark.
    history.replaceState(history.state, '', location.href);
    history.pushState(null, '', `${path}${location.search}${location.hash}`);
  }

  #open(id: string | null, page: Page | null = null) {
    this.selected = id;
    this.page = page;
    this.departure = 0;
    this.wind = false;
    this.scrub = null;
    this.pop = null;
    this.hovered = null;
    this.#emit('hover', 'select', 'change');
    if (page && !this.providers.length)
      loadProviders().then(
        (providers) => {
          this.providers = providers;
          this.#emit('change');
        },
        (error) => console.warn('Ride On: no forecast providers', error),
      );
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

  /** Opens a preferences page. The map stays where it is. */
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
    this.#setShortlist(edit(this.shortlist));
    if (!recs || shownDay(recs) !== this.day) {
      for (const id of this.shortlist)
        if (!before.has(id)) this.checking.add(id);
      this.#recommend();
    } else {
      this.#asked++;
      this.asking = false;
      this.recs = recs;
      this.days = recs.days;
      this.checking.clear();
      this.#emit('change');
    }
    this.#queued++;
    this.#writes = this.#writes
      .then(() => this.#save(edit))
      .then(
        (saved) => {
          // A newer list from the server (another device) wins once nothing else is queued.
          if (--this.#queued || saved.join() === this.shortlist.join()) return;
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

  /** The shortlist's rides from `start` to `end`, and the strip's seven days. */
  async #ask(routeIds: string[], start: string, end: string) {
    const response = await api('/api/recommendations', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        routeIds,
        days: { kind: 'range', start, end },
        previewDays: 7,
      }),
    });
    if (!response.ok)
      throw new Error(`recommendations answered ${response.status}`);
    return (await response.json()) as Recommendations;
  }

  /**
   * Scores the current shortlist on the day on show. Only the latest answer counts. Without a day, the
   * first answer only finds the best one: a week's answer ranks each route once, on its own best day, so
   * the list needs a second.
   */
  async #recommend() {
    const asked = ++this.#asked;
    const routeIds = [...this.shortlist];
    this.recsFailed = false;
    const { saved } = this.#changes;
    if (!routeIds.length || this.paused) {
      this.#changes.scored = saved;
      this.asking = false;
      this.recs = null;
      this.days = [];
      this.checking.clear();
      this.#emit('change');
      return;
    }
    this.asking = true;
    this.#emit('change');
    try {
      const today = browserToday();
      const last = addDays(today, 6);
      // An old link, or a tab left open past midnight, asks for the week again.
      const day =
        this.day && this.day >= today && this.day <= last ? this.day : null;
      let recs = await this.#ask(routeIds, day ?? today, day ?? last);
      if (asked !== this.#asked) return;
      const show = dayToShow(recs.days, day);
      if (show && show !== day) {
        this.days = recs.days;
        this.#show(show, false);
        this.#emit('change');
        recs = await this.#ask(routeIds, show, show);
        if (asked !== this.#asked) return;
      }
      this.days = recs.days;
      this.recs = recs;
      this.#changes.scored = saved;
      this.departure = 0;
      this.checking.clear();
    } catch (error) {
      if (asked !== this.#asked) return;
      console.warn('Ride On: no recommendations', error);
      this.recsFailed = true;
      // The list still shows the last day's rides, so the strip goes back to it.
      const last = shownDay(this.recs);
      const rescoring = this.#changes.scored < saved;
      this.#changes.scored = saved;
      if (last && last !== this.day)
        this.#show(last, last !== bestDay(this.days));
      else if (!last || !rescoring) return this.#answered();
      this.#showToast("Couldn't check the forecast");
    }
    this.#answered();
  }

  #answered() {
    this.asking = false;
    this.#emit('change');
  }

  /** A chosen day goes in the URL (SPEC §4). The best day doesn't: `/` always means the best day. */
  #show(day: string, chosen: boolean) {
    this.day = day;
    const url = new URL(location.href);
    if (chosen) url.searchParams.set('day', day);
    else url.searchParams.delete('day');
    if (url.href !== location.href)
      history.replaceState(history.state, '', url);
  }

  /** Choosing the same day again only asks again after a failure. */
  chooseDay(day: string) {
    if (day === this.day && !this.recsFailed) return;
    this.#show(day, true);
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

  undo() {
    const undo = this.toast?.undo;
    this.toast = null;
    undo?.();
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
