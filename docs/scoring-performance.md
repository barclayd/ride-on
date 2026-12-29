# Should Ride On move scoring to Rust?

See the [current API comparison](rust-api-comparison.md) for the Rust,
packed JavaScript and TypeScript benchmarks against `comfort-v0.24`.

The Worker uses TypeScript throughout. The optimised implementation cut the
median warm request for 12 routes over five days from **2,529 ms to 258 ms**
in local workerd. The scoring rules and API response stayed the same.

## Full TypeScript implementation

These are median end-to-end times from five warm requests per case against
[`e768c1f`](https://github.com/barclayd/ride-on/commit/e768c1f)
and the optimised Worker. Both used `comfort-v0.24`. Each run included local D1,
KV, ranking, evidence, tracking writes and reading the full response body.
WeatherKit was mocked. Warm requests made zero upstream calls.

| Routes × days | Departures | Weather | Before | After | Speedup |
| --- | ---: | --- | ---: | ---: | ---: |
| 3 × 1 | 36 | Steady | 278 ms | 63 ms | 4.4× |
| 3 × 1 | 36 | Changing | 332 ms | 77 ms | 4.3× |
| 12 × 5 | 720 | Steady | 2,529 ms | 258 ms | 9.8× |
| 12 × 5 | 720 | Changing | 3,047 ms | 374 ms | 8.1× |

Each comparison reuses forecast times, coverage and departure windows across
days. It scores every departure, then builds detailed evidence for the rides
it returns. The cache stores a shared timeline when it can reconstruct every
instant and period exactly. Older entries remain readable.

Run both workloads from `api/` with Node 24 or later.

```sh
node scripts/benchmark-planning.ts --suite
node scripts/benchmark-planning.ts --suite --varied
```

Each command imports 12 synthetic routes, exercises the small plan first,
then expands it to all 12 routes. Each plan gets one initial request and one
untimed warm-up before measurement. The second plan reuses three routes'
forecasts, so its initial request is only a partial cache miss. The varied
case adds winding routes, changing hourly weather, sunshine and cloud weights,
a gust limit and a preference for tailwinds.

For the before-and-after comparison, the harness fixed route IDs and
normalised generated recommendation IDs and references. All four complete
warm responses matched byte for byte. The checked-in suite checks repeatability
within each run. These local times do not predict production latency or
billable CPU time.

## Original Rust experiment

On the five-day search, reusing parsed timestamps
and combining repeated calculations in TypeScript cut median request time
by **38%** and engine time by **44%**. The optimised TypeScript and Rust
versions finished within 1% of each other on both searches, a smaller
difference than the variation between runs.

The [follow-up experiment](rust-scoring.md) also batches temperature charts,
compares Wasm with a native Linux container and measures the call overhead.

## Warm results

Medians of ten local runs per variant. The smaller plan had three routes on
one day and 36 possible departures. The larger plan had 12 routes over five
days and 720 possible departures.

| Implementation | Engine, 1 day | Engine, 5 days | Full request, 1 day | Full request, 5 days |
| --- | ---: | ---: | ---: | ---: |
| Original TypeScript | 83 ms | 1,643 ms | 288 ms | 2,629 ms |
| Rust scoring loops | 75 ms | 1,513 ms | 270 ms | 2,514 ms |
| TypeScript with timestamp reuse | 54 ms | 1,060 ms | 239 ms | 1,785 ms |
| Reuse plus one-pass TypeScript | 47 ms | 920 ms | 213 ms | 1,638 ms |
| Reuse plus Rust scoring loops | 48 ms | 918 ms | 215 ms | 1,632 ms |

On the five-day request, porting two loops to Rust while combining their
passes saved 4.4%. Timestamp reuse alone saved 32.1%. With both improvements,
the middle half of full request times was 1,616–1,653 ms for TypeScript and
1,609–1,659 ms for Rust. The two implementations were effectively tied.

## Where the time went

The [comparison service](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/service.ts#L463) evaluates
each date against the same forecast horizon. For every date,
[recommendRides](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/engine.ts#L994) builds lookups and
[daySummary](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/multi-day.ts#L99) rebuilds coverage intervals.
The best departures and alternatives also scan hourly samples for their
[forecast details](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/forecast-details.ts#L95).

In the large warm request, six modules made **10,677,766 calls to `Date.parse`
for 271 distinct strings**. The small request made 804,376 calls for 247 strings.
The experiment cached the milliseconds for each exact string in a map
reset per request and capped at 4,096 entries. The six modules handled
weather sampling, temperature interpolation, temperature charts, forecast
details, cache checks and coverage.
It preserved the original forecast, time-zone rules and freshness checks.

A V8 CPU profile of two warm five-day requests attributed 58.6% of samples
to `recommendRides`. A subset of those samples, 19.7% of the total, fell in
[assessCandidate](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/engine.ts#L317). That includes
weather lookup, eligibility, scores and explanations. Even doubling the speed
of that entire function would save about 10% of sampled work if everything
else stayed constant. These are inclusive shares, so nested rows overlap.

| Function | Share of profile |
| --- | ---: |
| [Temperature chart](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/temperature-along-ride.ts#L165) | 12.9% |
| [Forecast lookup preparation](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/weather-sampling.ts#L6) | 11.5% |
| [Forecast details](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/forecast-details.ts#L10) | 10.1% |
| [Coverage intervals](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/weather/coverage.ts#L29) | 8.8% |
| [Precipitation summary](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/weather/precipitation.ts#L33) | 3.7% |
| [Mean wind direction](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/wind-direction.ts#L3) | 2.5% |

## What the comparison covers

The benchmark used API v0.52.0, `comfort-v0.22`, revision
[`056aa8d`](https://github.com/barclayd/ride-on/commit/056aa8dff1dc7af7aa492c903578af34085b3cf4).
Run `node scripts/benchmark-planning.ts` from `api/` for the original five-day
fixture. It imports 12 synthetic 100 km routes with 201 points each and serves
240 hours of mocked Apple Weather. The first request made 144 mocked calls.
Timed repetitions made zero. The three-route case used the first three routes
and the first date.

[Cloudflare runs Rust on Workers via WebAssembly](https://developers.cloudflare.com/workers/languages/rust/).
The experiment compiled two numeric loops with Rust 1.91.1 for
`wasm32-unknown-unknown` at optimisation level 3. One calculated the
[weighted weather score](https://github.com/barclayd/ride-on/blob/056aa8dff1dc7af7aa492c903578af34085b3cf4/api/src/recommendations/engine.ts#L638) and its
five ideal-factor variants together. The other summarised precipitation and
wind direction for each ride and hour. The measured path included packing
observations into Wasm memory and reading results back. A TypeScript control
performed the same reductions directly on the rows. Both left weather sampling,
minimum standards, sorting, explanations and the rest of the API in TypeScript.

A separate check varied hourly wind, rain, temperature and sky conditions.
The first Rust version rounded some intermediate wind directions to 293°
where V8 returned 292°. Calling the same V8 maths functions from Rust restored
agreement. The final check compared all six score calculations and both
summaries for every assessed departure, including discarded candidates.
Timed full responses matched after normalising generated
recommendation IDs and references.

## How to read these times

Measurements used an Apple M4 Max with Node 25.6.1 driving local workerd
1.20261006.1 through Miniflare. The harness warmed each variant and rotated
the execution order. The baseline ran the original calculations with the
experiment switches disabled. The engine test replayed the same in-memory
arguments to `recommendRides` for each date and returned a compact ranking.
Full request times include Worker dispatch, local D1 and KV, validation, scoring,
tracking writes and reading the response body. The harness cleared synthetic
tracking snapshots between requests, outside the timer.

These are local elapsed times. Production CPU, network waits, cold starts and
a complete Rust API were outside the experiment. Live provider latency would
reduce the percentage saving when forecasts are missing from cache. The
fixtures do not exercise mixed regions, ride history, seasonal adjustments or
the dry-road model.

## Production follow-up

Compare deployed Worker CPU and endpoint latency separately for cache hits
and misses. Revisit a Rust module if a specific numeric loop dominates.
