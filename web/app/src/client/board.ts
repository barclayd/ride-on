import { addDays } from '@ride-on/core/format';
import { TypedEventTarget } from 'remix/component';
import {
  api,
  get,
  type Library,
  loadLibrary,
  type Selection,
} from './library.ts';
import { handOver, routeSlots } from './slots.ts';
import {
  bestDay,
  browserToday,
  type DaySummary,
  dayParam,
  dayToShow,
  MAX,
  type Recommendations,
  shownDay,
} from './view.ts';

type Swap = { add: string; out: string };
const json = { 'Content-Type': 'application/json' };

/**
 * The signed-in screen's state: the library, the shortlist and its scores. The panel, its overlays and
 * the map all use this one instance (Bun puts it in a chunk they share). Events: `change` for any
 * change, `shortlist` when the map has to recolour, `hover` when a route is pointed at.
 */
class Board extends TypedEventTarget<{
  change: Event;
  shortlist: Event;
  hover: Event;
}> {
  library: Library | null = null;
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
  /** The full-shortlist sheet: the route going in and the one picked to make way. */
  pop: Swap | null = null;
  toast: { text: string; undo: boolean } | null = null;
  #version = 0;
  #loading: Promise<Library | null> | null = null;
  #writes = Promise.resolve();
  #queued = 0;
  #asked = 0;
  #undo: (Swap & { recs: Recommendations | null }) | null = null;
  #toastTimer: ReturnType<typeof setTimeout> | undefined;

  #emit(...types: ('change' | 'shortlist' | 'hover')[]) {
    for (const type of types) this.dispatchEvent(new Event(type));
  }

  name(id: string) {
    return this.library?.routes.find((route) => route.id === id)?.name ?? '';
  }

  /** The scores on show are for another day, and the chosen day's are on their way. */
  get stale() {
    return this.asking && !!this.recs && shownDay(this.recs) !== this.day;
  }

  /** Loads the library once, then scores the shortlist. */
  load() {
    if (!this.#loading) this.day = dayParam(location.search);
    this.#loading ??= loadLibrary().then(
      (library) => {
        this.library = library;
        this.#version = library.version;
        this.#setShortlist(library.shortlist);
        this.#emit('change');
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

  #setShortlist(ids: string[]) {
    this.shortlist = ids;
    this.slots = routeSlots(ids);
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
          this.#showToast("Couldn't save your shortlist", false);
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
    if (!routeIds.length) {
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
      this.checking.clear();
    } catch (error) {
      if (asked !== this.#asked) return;
      console.warn('Ride On: no recommendations', error);
      this.recsFailed = true;
      // The list still shows the last day's rides, so the strip goes back to it.
      const last = shownDay(this.recs);
      if (last && last !== this.day) {
        this.#show(last, last !== bestDay(this.days));
        this.#showToast("Couldn't check the forecast", false);
      }
    }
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
    this.pop = null;
    this.#undo = { add, out, recs: this.recs };
    handOver(out, add);
    this.#commit((ids) =>
      ids.includes(add) ? ids : ids.map((id) => (id === out ? add : id)),
    );
    this.#showToast(`${this.name(out)} moved to your library`, true);
  }

  undo() {
    const undo = this.#undo;
    if (!undo) return;
    this.#undo = null;
    this.toast = null;
    handOver(undo.add, undo.out);
    this.#commit(
      (ids) =>
        ids.includes(undo.out)
          ? ids
          : ids.map((id) => (id === undo.add ? undo.out : id)),
      undo.recs,
    );
  }

  #showToast(text: string, undo: boolean) {
    clearTimeout(this.#toastTimer);
    this.toast = { text, undo };
    if (!undo) this.#undo = null;
    this.#emit('change');
    this.#toastTimer = setTimeout(() => {
      this.toast = null;
      this.#undo = null;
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
