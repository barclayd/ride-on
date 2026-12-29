import { CalendarCheck, Flag, Search, Sparkles } from 'lucide-static';
import { on } from 'remix/component';
import { board } from './board.ts';
import { icon } from './icons.tsx';
import type { Pill } from './view.ts';

/** Pointing at a row lifts its line on the map, and pointing at a line lights its row. */
export const hover = (id: string) => [
  on<HTMLElement>('mouseenter', () => board.hover(id)),
  on<HTMLElement>('mouseleave', () => board.hover(null)),
];
export const hovered = (id: string) => (board.hovered === id ? ' hover' : '');

const PILLS = {
  Planned: CalendarCheck,
  'Best pick': Sparkles,
  'Best available': Flag,
};
/** What a ride is, at the top of its card and its page. */
export const pill = (pick: Pill, day?: string) => (
  <span class={pick === 'Best available' ? 'pill plain' : 'pill'}>
    {icon(PILLS[pick])}
    {day ? `${pick} · ${day}` : pick}
  </span>
);

/** The header's search, which filters every list of routes. */
export const search = (query: string, change: (query: string) => void) => (
  <label class="search">
    {icon(Search)}
    <input
      type="search"
      placeholder="Search routes"
      aria-label="Search routes"
      value={query}
      mix={on('input', (event) => change(event.currentTarget.value))}
    />
  </label>
);
