# Rust and the current Ride On API

[Results and migration decision](../../docs/rust-api-comparison.md) ·
[Worker requests](results/http.csv) · [Engine CPU](results/cpu.csv) ·
[Native Rust](results/native.csv)

This is a local experiment against [`305657d`](https://github.com/barclayd/ride-on/commit/305657de7263f959b0308de240454fdefcd8f224)
and `comfort-v0.24`. The production build has no dependency on the benchmark.
It creates disposable D1 and KV stores, imports synthetic GPX files through
the API, generates an ephemeral signing key and serves fixture data through
the integration harness. Unmatched subrequests fail the run.

## Reproduce

This experiment instruments the original TypeScript scoring loop. Use commit
`3f94842` in a separate checkout to reproduce it. For the current Rust Worker
comparison, follow [the new benchmark instructions](../../docs/rust-api.md).

Use an Apple Silicon Mac or another little-endian machine with Node 25.6.1,
Bun, Rust 1.91.1 and the `wasm32-unknown-unknown` target. Install the API
dependencies from the lockfile. Run from the repository root.

```sh
(cd api && bun install --frozen-lockfile)
rustup target add wasm32-unknown-unknown
cd evaluation/rust-api
bash run.sh --smoke
bash run.sh
```

The smoke test uses one round per workload. The full run prints the summary
and writes CSV files to ignored `target/`. Use `node summarize.mjs results`
to check the committed measurements without running any benchmarks. To
inspect the earlier HTTP run under contention, use
`node summarize.mjs results contended`. The
input CSV files are specific to the five workloads and 30 balanced rounds.

## What changes between runs

* **Current** runs the existing `recommendRides` loop and its hourly indexes.
* **Packed JS** groups complete hourly observations by site. It packs the
  route's time offsets, lengths, bearings, preferences and forecasts into a
  reusable `Float64Array`. It uses the API's existing thermal and wind
  functions, sharing the same lookup and projection strategy as Rust.
* **Rust/Wasm** writes the same array directly into Wasm memory, runs one
  synchronous call per route-day and reads the 13 totals per departure in
  place. The buffer grows on demand. The hot loop allocates nothing and
  keeps summation in route order. Both packed versions precompute direction
  vectors before projecting wind along and across the route. Temperature
  extrema include interior knots. Instantaneous wind and sky use the nearest
  hour with ties going to the earlier reading. Rain, cloud and gusts use the
  containing period.
* **Native Rust** replays those exact Wasm input arrays on one thread. It
  measures the numeric loop only. The release build uses host CPU features,
  link-time optimisation and one code generation unit. The Worker build
  uses portable Wasm. The crate has no dependencies.

The JS and Rust maths differ slightly. Rust uses a square root for the
bounded wind magnitude and computes the nonnegative three-halves power as
`x * sqrt(x)`. Both are tested on the supplied weather range. Other inputs
can round differently. The comparison includes algorithm, data layout,
compiler and runtime effects.

## Correctness checks

[worker.mjs](worker.mjs) makes guarded substitutions in memory during
bundling. The benchmark fails if an expected insertion point moves or the
scoring version changes. It sets deterministic route IDs before import so
the three databases break ties identically. Each Worker handles one request
at a time. The temporary measurement state and synchronous buffers are
specific to this harness.

Before timing, [bench.mjs](bench.mjs) compares every first-pass candidate,
including the unselected departures. It checks identical packed JS and
Wasm inputs and compares all 13 unrounded outputs within
`1e-10 × max(1, abs(reference))`. The native runner applies the same
tolerance against Wasm. The API comparison permits **no numeric tolerance**.
All warm response bodies must match byte for byte after replacing the
generated recommendation IDs and references. The CSV includes a short
digest for auditing. Equality is checked on the full text. The CPU runner
also compares every complete daily and merged result.

This fast path assumes continuous deterministic Apple hours, full location
coverage, usable elevation and no seasonal or adaptive adjustment. The
benchmark throws on unsupported coverage or a missing required reading.
It is unsuitable for deployment without eligibility checks, tests for
irregular intervals, forecast gaps, additional providers and settings,
and a fallback to the current implementation.

## Timing boundaries

* **HTTP** uses local workerd. The Node timer starts before authenticated
  dispatch and stops after reading the entire response. It includes D1, KV,
  the recommendation service, all output and tracking work applicable to
  the request. It excludes client schema validation and cleanup. Tracking
  contexts are removed from the disposable database outside each timer to
  avoid hitting the test rider's storage cap. One cache fill, one parity
  pass and three warm-ups precede 30 measured rounds. No measured request
  may contact an upstream service. The full six possible orders repeat five
  times so every implementation spends ten rounds in each position.
* **Engine CPU** uses Node V8 with the same source substitutions, synthetic
  routes and settings. Normalisation happens before timing. It measures
  main-thread user plus system CPU from a fresh per-comparison cache through
  the daily `recommendRides` calls and `mergeDays`, including departure
  planning and outlines. It uses the full 240-hour forecasts and excludes
  other threads such as background GC. Six warm-up rounds precede the same
  30 balanced rounds. This separate experiment estimates compute cost and
  cannot be subtracted from the HTTP observations.
* **Native** uses a monotonic wall clock with preloaded buffers, after one
  warm-up batch. Each of 30 observations averages 50 iterations for small
  cases or three for large ones. Allocation, input conversion, transfer,
  ranking, detailed forecasts and output encoding are outside this timer.

In both JS runners `search` includes the first pass over all departures,
packing, reductions and per-candidate policy, through array construction
before sorting. `kernel` covers only the packed numeric loop and call.
A zero in this column for the current implementation means there is no
separate packed loop. The in-Worker timers are local millisecond readings.
Summing small intervals can produce zeros. Use the independent CPU run for
small comparisons. In HTTP, `engine` measures the daily scoring calls inside
the service. Planning and merging occur outside that interval. `legs`
counts first-pass leg visits and `inputBytes` sums all batch writes.

Times are milliseconds. Medians average the two central observations.
p95 uses the nearest rank, the second slowest observation of 30. The paired
saving is the median of `100 × (1 − variant / control)` within each round.
Brackets show the 10th and 21st ordered savings. Under independent rounds
this would be a roughly 96% distribution-free interval for the median.
Neighbouring runs can share load and JIT state, so treat this as a
sensitivity check. All measured rounds are retained.
