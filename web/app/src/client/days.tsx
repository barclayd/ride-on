import { Umbrella } from 'lucide-static';
import { on } from 'remix/component';
import { colour, icon } from './icons.tsx';
import type { DayTile } from './view.ts';

/** A day and its best score, on the home page's strip and in a ride's own week. */
export const dayButton = (tile: DayTile, choose: (date: string) => void) => (
  <button
    key={tile.date}
    class={`day${tile.selected ? ' sel' : ''}${tile.kind === 'off' ? ' off' : ''}`}
    type="button"
    aria-pressed={tile.selected}
    aria-label={tile.label}
    disabled={tile.kind === 'off'}
    mix={on('click', () => choose(tile.date))}
  >
    {tile.dots && (
      <span class="pdots" aria-hidden="true">
        {tile.dots.map((id) => (
          <i key={id} style={{ background: colour(id) }} />
        ))}
      </span>
    )}
    <span class="day-n">{tile.name}</span>
    <span class="track">
      <span class="dbar" style={{ height: `${tile.height}px` }} />
    </span>
    <span class={tile.gold ? 'day-s gold' : 'day-s'}>
      {tile.kind === 'rain' ? icon(Umbrella) : tile.text}
    </span>
  </button>
);
