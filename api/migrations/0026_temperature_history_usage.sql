-- Aggregate WeatherKit request budget only. Never store hourly history in D1.
CREATE TABLE temperature_history_usage (
  date TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL
);
