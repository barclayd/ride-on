# Should Ride On move scoring to Rust?

Keep the API in TypeScript. On the five-day search, reusing parsed timestamps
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
| Current TypeScript | 83 ms | 1,643 ms | 288 ms | 2,629 ms |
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

## Next step

Pass a bounded timestamp lookup through the comparison explicitly. Keep it
local to one request so concurrent riders share no state. Check missing hours,
period boundaries, mixed providers and stale preview dates against existing
replays. Then measure deployed Worker CPU and endpoint latency separately
for cache hits and misses. Consider a Rust module again if a specific numeric
loop still dominates after those changes.
