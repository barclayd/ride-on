export const cleanStravaFlows = async (db: D1Database) => {
  await db.batch([
    db
      .prepare('DELETE FROM strava_flows WHERE expires_at <= ?')
      .bind(Date.now()),
    db
      .prepare('DELETE FROM strava_limits WHERE window < ?')
      .bind(Math.floor(Date.now() / 60_000) - 10),
  ]);
};
