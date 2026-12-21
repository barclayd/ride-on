import type { JSX } from 'preact';

// Use the same rounded score the rider sees, regardless of the ride's rank.
export const isGold = (score: number | null) => score !== null && score >= 90;

export const ScoreNumber = ({ score }: { score: number | null }) =>
  isGold(score) ? <span class="ro-gold-number">{score}</span> : (score ?? '–');

// The reflection starts under the pointer. Only subsequent moves ease towards it,
// so entering at either end never sends a shine travelling across the bar.
type Pointer = JSX.TargetedPointerEvent<HTMLSpanElement>;
const reflect = ({ currentTarget: light, clientX, clientY }: Pointer) => {
  const { left, top, width, height } = light.getBoundingClientRect();
  const x = Math.max(0, Math.min(width, clientX - left));
  const y = Math.max(-1, Math.min(1, ((clientY - top) / height - 0.5) * 2));
  light.style.setProperty('--ro-light-x', `${x}px`);
  light.style.setProperty('--ro-light-spread', String(1 + y * 0.14));
  light.dataset.lit = light.hasAttribute('data-lit') ? 'moving' : 'still';
};
const rest = (event: Pointer) => {
  delete event.currentTarget.dataset.lit;
};

export const ScoreBar = ({ score }: { score: number | null }) => {
  const gold = isGold(score);
  return (
    <div class="ro-score-bar" aria-hidden="true">
      <div
        class="ro-score-fill"
        data-gold={gold || undefined}
        style={{ width: `${score ?? 0}%` }}
      >
        {gold && (
          <span
            class="ro-score-light"
            onPointerEnter={reflect}
            onPointerMove={reflect}
            onPointerLeave={rest}
            onPointerCancel={rest}
            onPointerUp={(event) => {
              if (event.pointerType !== 'mouse') rest(event);
            }}
          >
            <span />
          </span>
        )}
      </div>
    </div>
  );
};
