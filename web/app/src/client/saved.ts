import { write } from './geometry-cache.ts';
import type { LibraryRoute } from './library.ts';
import type { Plan } from './plans.ts';
import type { User } from './prefs.ts';
import { bestDay, type DaySummary, type Recommendations } from './view.ts';

// The last visit, so the next one has something to paint while it loads (SPEC §7.7): the rider, their
// routes and their shortlist under one key, and the last answer for each day under its date. Signing out
// clears it all.

export type Visit = {
  user: User;
  routes: LibraryRoute[];
  shortlist: string[];
  /** The selection's version. */
  version: number;
  /** The day strip, from the newest answer. */
  days: DaySummary[];
  plans?: Plan[];
  /** Planned rides' answers, each under what it was for. */
  planAnswers?: [string, Recommendations][];
};
/** `key` says what the answer was for (`scoringKey` in prefs.ts). */
export type Answer = { key: string; recs: Recommendations };

export const saveVisit = (visit: Visit) =>
  write((store) => {
    store('saved').put(visit, 'visit');
  });

/** Days before `today` go, as nothing asks for them again. */
export const saveAnswer = (day: string, answer: Answer, today: string) =>
  write((store) => {
    const saved = store('saved');
    saved.delete(IDBKeyRange.upperBound(today, true));
    saved.put(answer, day);
  });

/**
 * The last visit of the rider who's signed in now, and its answer for `asked`, or else for the best day
 * from `today` on. Anyone else's goes.
 */
export const readSaved = async (
  userId: string,
  today: string,
  asked: string | null,
) => {
  let visit: Visit | undefined;
  let answer: Answer | undefined;
  let day: string | null = null;
  await write((store) => {
    const saved = store('saved');
    const found: IDBRequest<Visit | undefined> = saved.get('visit');
    found.onsuccess = () => {
      if (!found.result) return;
      if (found.result.user.id !== userId) {
        saved.clear();
        return;
      }
      const days = found.result.days.filter(({ date }) => date >= today);
      visit = { ...found.result, days };
      day = asked ?? bestDay(days) ?? null;
      if (!day) return;
      const kept: IDBRequest<Answer | undefined> = saved.get(day);
      kept.onsuccess = () => {
        answer = kept.result;
      };
    };
  });
  return visit ? { visit: visit as Visit, day, answer } : null;
};
