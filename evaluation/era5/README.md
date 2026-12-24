# ERA5 seasonal sunshine validation

## Decision criteria

Use a grey ride with 25% sunshine importance as the stress test. Its
seasonal relief is linear between 25% and 40% sunny daylight and clipped
to zero or half the original loss beyond those thresholds. Compare the
result to the same calculation with observed WMO normals. A gap today
gives zero relief. Keep the current behaviour unless an independent test
meets all of these product tolerances.

* Reduce mean absolute score error by at least 35% against leaving gaps
  unadjusted, and keep it under 1.5 points.
* Keep the 90th percentile absolute error below 4.5 points and the share
  above eight points below 3%.
* Check the months where observations give relief separately. Keep their
  mean absolute error under three points. Many sunny months already have
  zero error in the current system.
* Review results by season, hemisphere, latitude, elevation, coast and
  adjustment band. Avoid extending to a region with obvious systematic
  problems, even if the pooled result passes.

Assign whole 10° geographic blocks to four folds by a fixed hash. Reserve
fold zero for the final decision and remove calibration stations within
100 km of a held-out station. All twelve months of a station stay together.
Compare the physical threshold and calibrated estimates on development
folds before opening the reserved fold. Report out-of-fold performance
across the whole network alongside the reserved test. These are engineering
acceptance criteria chosen for this trial. They are not WMO standards.

## Frozen model and coverage

The development sample favoured a regularised quadratic fit over a direct
120 W/m² threshold and a smaller linear model. The predictors are the
fractions of daylight above 120, 300 and 500 W/m², mean capped beam intensity
and mean sine of solar elevation while lit. For radiation variables use
75% of the target month and 12.5% from each adjacent month. Include annual
averages of all five variables and terrain elevation clipped to 0–3 km.
Fit the monthly sunshine fraction by ordinary ridge regression with penalty 0.1.
Keep the final geographic test separate until the model is fixed.

Test the estimates after clipping to 0–1, rounding to steps of 0.004 at
each grid point and bilinear interpolation at the station. Limit the grid
to 66°S–66°N, requiring all contributing corners to be within one grid
step of a point with at least 1% land. Also report the raw comparison at
every station and overall score error with unsupported locations left alone.

## Reproduction

Run from the repository root with the API dependencies installed, Python,
uv and Bun. This is an offline maintenance job. The download is about 14 GB
and a complete run needs about 16 GB of free temporary space. Use a fresh
folder for a different dataset. The downloader resumes completed chunks.

```sh
work=$(mktemp -d)
bun evaluation/era5/daylight.ts > "$work/daylight.json"
run_era5_tool() {
  uv run --isolated --with requests==2.34.2 --with numcodecs==0.18.0 \
    --with numpy==2.5.5 python -B "evaluation/era5/$1.py" "${@:2}"
}
run_era5_tool test_pipeline
run_era5_tool sample "$work/raw"
run_era5_tool reduce "$work"
run_era5_tool validate "$work"
run_era5_tool validate "$work" --final
```

The input hash is SHA-256 of concatenated binary SHA-256 digests of
the original compressed chunks. Order is land fraction, geopotential,
then hourly radiation in the deterministic order in `reduce.py`. The static
fields use 1991-01-02 00:00 UTC. Preserve the hash and check the station
version and calibration before replacing a grid. Keep the raw chunks out
of source control.

## Publishing a reviewed grid

`run_era5_tool export "$work"` verifies the input hashes and repeats the
geographic checks. When both pass, it fits on all eligible stations and
writes `api/src/climate/era5-sunshine.json` and `evaluation/era5/validation.json`.
The former stores successive longitude runs at each latitude, starting at
90°N with longitude zero at Greenwich. Each point stores twelve consecutive
bytes from January to December in units of 0.004. Every point occupies
sixteen base64 characters with no padding. The Worker reads only the
corners it needs.

Run `bun evaluation/era5/boundary.ts` to measure jumps at exposed station
boundaries. See [the decision and limitations](../../docs/global-sunshine.md)
before reviewing a new version. The API tests pin the grid and WMO files to
the hashes in the validation report.
