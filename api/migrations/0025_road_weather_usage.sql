-- An aggregate counter only. Raw WeatherKit history never enters D1.
CREATE TABLE road_weather_usage (
  date TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL
);
