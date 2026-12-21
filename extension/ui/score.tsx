// Use the same rounded score the rider sees, regardless of the ride's rank.
export const isGold = (score: number | null) => score !== null && score >= 90;

export const ScoreNumber = ({ score }: { score: number | null }) =>
  isGold(score) ? <span class="ro-gold-number">{score}</span> : (score ?? '–');

export const ScoreBar = ({ score }: { score: number | null }) => (
  <div class="ro-score-bar" aria-hidden="true">
    <div
      class="ro-score-fill"
      data-gold={isGold(score) || undefined}
      style={{ width: `${score ?? 0}%` }}
    />
  </div>
);
