/** Distance-weighted circular mean of meaningful wind directions, in degrees
 * from true north. Calm samples carry no directional evidence. */
export const meanWindFrom = (
  rows: readonly {
    distanceM: number;
    windSpeedKph: number;
    windFromDegrees: number;
  }[],
): number | null => {
  let distance = 0,
    speed = 0,
    north = 0,
    east = 0,
    directedDistance = 0;
  let direction: number | undefined;
  let cos = 0,
    sin = 0;
  for (const row of rows) {
    distance += row.distanceM;
    speed += row.windSpeedKph * row.distanceM;
    if (row.windSpeedKph < 3) continue;
    if (direction !== row.windFromDegrees) {
      direction = row.windFromDegrees;
      const radians = (direction * Math.PI) / 180;
      cos = Math.cos(radians);
      sin = Math.sin(radians);
    }
    north += cos * row.distanceM;
    east += sin * row.distanceM;
    directedDistance += row.distanceM;
  }
  if (
    !distance ||
    speed / distance < 3 ||
    !directedDistance ||
    Math.hypot(north, east) / directedDistance < 0.3
  )
    return null;
  return (
    Math.round(((Math.atan2(east, north) * 180) / Math.PI + 360) % 360) % 360
  );
};
