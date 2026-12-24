// A score reads the same everywhere: rounded, as the rider sees it.
export const isGold = (score: number | null) =>
  score !== null && Math.round(score) >= 90;

// Under 50 a ride is Not recommended, so it never carries the Best pick or Best available flag.
export const notRecommended = (score: number | null) =>
  score !== null && Math.round(score) < 50;

export const scoreWord = (score: number) => {
  const s = Math.round(score);
  return s >= 75
    ? 'Great'
    : s >= 60
      ? 'Good'
      : s >= 50
        ? 'Fair'
        : 'Not recommended';
};
