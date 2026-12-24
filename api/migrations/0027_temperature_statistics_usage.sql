-- A separate aggregate budget prevents monthly lookups from using up the
-- existing allowance for recent daytime temperatures.
CREATE TABLE temperature_statistics_usage (
  date TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL
);
