import { isGold } from '@ride-on/core/score';

export const ScoreNumber = ({ score }: { score: number | null }) =>
  isGold(score) ? <span class="ro-gold-number">{score}</span> : (score ?? '–');

// The halo sits behind the fill. It's a sibling because the fill clips its own light.
export const ScoreBar = ({ score }: { score: number | null }) => {
  const gold = isGold(score);
  const width = `${score ?? 0}%`;
  return (
    <div class="ro-score-bar" aria-hidden="true">
      {gold && <div class="ro-gold-halo" style={{ width }} />}
      <div
        class="ro-score-fill"
        data-gold={gold || undefined}
        style={{ width }}
      />
    </div>
  );
};
