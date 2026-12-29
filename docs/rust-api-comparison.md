# Would Rust speed up the Ride On API?

**Keep the API in TypeScript. Optimise how it reads hourly weather before
considering a Rust migration.** Running the first scoring pass in Rust/Wasm
reduced median paired request time by about 7% for 720 departures and 17%
for 1,380. Small requests showed no reliable improvement. On the densest
workload a JavaScript version using the same data layout also saved about
17.6%. Rust had a measurable CPU advantage over that version, but I could
not establish an additional end-to-end benefit.

## What changed

I tested the current [`comfort-v0.24` Worker](https://github.com/barclayd/ride-on/commit/305657de7263f959b0308de240454fdefcd8f224)
on 29 December 2026. The [older Rust benchmarks](rust-scoring.md)
predate the [TypeScript scoring optimisations](scoring-performance.md).
This comparison starts with those optimisations in place.

[`POST /recommendations`](../api/src/app.ts#L797) loads rider settings and
routes, selects forecasts and evaluates feasible departures. The
[engine](../api/src/recommendations/engine.ts#L1160) makes one lightweight
pass over every departure, then revisits the winners to build detailed
weather, wind and temperature evidence. The first pass scales with routes,
days, possible start times and route length. Reducing the departure interval
makes this work grow even when the number of winners stays fixed.

The [Rust prototype](../evaluation/rust-api/src/lib.rs) handles the numeric
work in that first pass. It interpolates temperatures, finds extrema,
projects wind along and across the route, scores weather and accumulates
distance-weighted totals. It processes all starts for a route-day in one
call using reusable memory. The Worker keeps the existing decisions about
standards, ranking, history, evidence and response formatting.

The [packed JS control](../evaluation/rust-api/batch.mjs) uses the same
contiguous hourly data, precomputed vectors and lookup strategy while
keeping the production TypeScript comfort functions. It measures how much
we can gain by reorganising the work within the current stack.

## Complete Worker requests

The test used 201-point synthetic GPX routes, a 20 km/h rider and daylight
departures on 10 October or 10–14 October in Europe/London. Steady routes
follow a straight line with fixed weather. Changing cases combine winding
routes, hourly changes in wind, temperature, cloud and rain, high cold
sensitivity, sunshine preferences, a gust limit and both tailwind settings.
Most runs used 30-minute starts and included tracking writes. The densest
case used 15-minute starts and `displayOnly: true`, which skips those
writes. Compare variants **within each row**. The dense row changes two
settings and cannot isolate the effect of either one.

Each variant used its own local Worker, D1 and KV. The timer ran from
authenticated dispatch to reading the full body. All timed forecasts came
from cache. Across the five cases, every first-pass candidate (2,892 in
total) matched the current scorer. The full responses matched after
normalising generated recommendation IDs and references.

Each timing cell shows median / p95 wall milliseconds. The saving is the
median percentage reduction versus current within each of 30 balanced
rounds. The brackets give the 10th and 21st ordered savings. One slow
round can affect the p95 substantially. A negative saving means Rust took
longer. Per-round savings can differ from ratios of separate medians.

| Workload | Current | Packed JS | Rust/Wasm | Paired Rust saving | Rust faster |
| --- | ---: | ---: | ---: | ---: | ---: |
| Steady, 3 × 1 | 74.4 / 94.0 | 74.7 / 105.4 | 72.0 / 100.6 | −1.3% [−6.4, 6.5] | 13/30 |
| Changing, 3 × 1 | 116.5 / 273.4 | 115.5 / 251.7 | 114.6 / 163.6 | −4.8% [−10.7, 9.0] | 14/30 |
| Steady, 12 × 5 | 343.7 / 621.4 | 345.2 / 580.2 | 318.4 / 645.3 | 7.0% [1.4, 13.4] | 22/30 |
| Changing, 12 × 5 | 457.6 / 703.1 | 454.1 / 590.3 | 428.9 / 553.2 | 7.3% [1.4, 16.7] | 21/30 |
| Changing, 12 × 5, 15-minute steps | 449.6 / 613.5 | 384.1 / 506.0 | 375.9 / 497.8 | 16.6% [9.2, 22.6] | 26/30 |

Rust saved a median **21 ms and 31 ms per pair** on the two 720-start
plans and **72 ms** on the densest one. The first pass was only 11% of
the current changing 720-start request. The rest includes forecast
preparation, detailed winners, D1, KV and returning a 1.40 MB response.
On that workload Rust beat packed JS in 17/30 pairs. The range for the
incremental saving crossed zero in every workload. Neither variant
consistently improved p95.

The table uses the [second complete HTTP run](../evaluation/rust-api/results/http.csv).
I repeated all 450 requests after other local work slowed down. In the
[first run](../evaluation/rust-api/results/contended.csv), the current
steady 720-start median reached 906 ms. The paired savings for both
720-start workloads had ranges spanning zero. The dense case saved 12.1%
with Wasm and 12.3% with packed JS. Both runs are included so the impact of
host load is visible. Their absolute timings should stay separate.

## Engine CPU

These are median main-thread CPU milliseconds in Node V8 over 30 rounds
per implementation. Each run prepares a fresh comparison cache, scores
every day and merges the results. The savings columns use the median
of the percentage differences within each round. Positive savings mean less CPU time.

| Weather, routes × days | Starts | Current | Packed JS | Rust/Wasm | Rust saving vs current | Rust saving vs packed JS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Steady, 3 × 1 | 36 | 11.57 | 10.32 | 10.20 | 10.1% | 0.6% |
| Changing, 3 × 1 | 36 | 14.71 | 13.56 | 13.21 | 11.6% | 1.2% |
| Steady, 12 × 5 | 720 | 113.16 | 95.43 | 91.85 | 18.6% | 2.3% |
| Changing, 12 × 5 | 720 | 182.34 | 150.28 | 146.43 | 20.7% | 3.5% |
| Changing, 12 × 5, 15-minute steps | 1,380 | 228.63 | 160.01 | 151.07 | 33.2% | 5.0% |

Rust used less engine CPU than the current implementation in all 90 large
pairs. The first pass accounted for 22%, 26% and 38% of current engine CPU
in those three workloads. The maximum possible gain from this change is
bounded by that fraction. For 720 changing starts it fell from **46.55 ms
to 9.24 ms** including packing. The actual Wasm loop took 3.93 ms. The
remaining work includes sampling the hourly grid into the buffer, applying
policy and constructing candidates. Even eliminating the numeric loop
entirely would now leave most of the work intact.

Packed JS captured **83–89%** of the reduction in median engine CPU on
the three large workloads. For example, it saved 32.06 ms of the 35.91 ms
Rust saved on the changing 720-start plan. Rust has the strongest case
when scoring many departures per route, because each additional start
reuses the same packed geometry and weather.

## Native Rust

[Cloudflare's Rust Worker toolchain](https://developers.cloudflare.com/workers/languages/rust/)
targets WebAssembly. Running a native binary on Cloudflare would add a
[container and Durable Object](https://developers.cloudflare.com/containers/concepts/architecture/)
to the request path. I compiled the same loop for the M4 Max with host CPU
optimisations to see how much time could be available to pay for that hop.

| Numeric loop, 12 × 5 | Packed JS CPU | Wasm CPU | Native single-thread wall | Packed input |
| --- | ---: | ---: | ---: | ---: |
| Steady | 3.86 ms | 1.96 ms | 1.22 ms | 1.24 MB |
| Changing | 8.49 ms | 3.93 ms | 2.56 ms | 1.31 MB |
| Changing, 15-minute steps | 15.28 ms | 7.18 ms | 5.21 ms | 1.32 MB |

These are different clocks and runtimes. Native replays resident arrays,
with no RPC, setup or serialisation in the timer. The input column totals
all writes over 60 calls, with one buffer reused. A remote implementation
would need to batch them or store inputs near the scorer. Even an
instantaneous native loop could save at most the Wasm loop's few
milliseconds on this machine if everything else stayed equal.

The [previous Cloudflare experiment](../evaluation/native-scoring/README.md)
measured a different, larger `comfort-v0.23` port. Its four-thread native
container with mimalloc took 229 ms median client time for the large
fixture versus 133 ms for Wasm, despite faster processing. It illustrates
the transfer cost. It cannot predict the timings of this smaller kernel.

## Scope and production decision

The [source, checks, raw measurements and reproduction steps](../evaluation/rust-api/README.md)
are in the repository. This is a local benchmark of a hybrid Worker and a
native compute experiment. The API still runs entirely in TypeScript.
The host was a 14-core Apple M4 Max running Node 25.6.1, workerd
1.20261006.1 and Rust 1.91.1. The standalone Wasm module was 24,627
bytes (10,486 bytes gzipped).

* **Keep the API in TypeScript.** Authentication, route CRUD and plan storage
  bypass this loop. The agent and tracking refresh paths share the
  [comparison service](../api/src/recommendations/service.ts) but have
  different inputs and persistence costs. I have no traffic mix or production
  CPU traces from which to infer a fleet-wide speedup. A language change
  alone leaves upstream weather, D1 and KV wait times in place.
* **Try the packed layout first** if large searches are a meaningful share
  of traffic. Limit it to complete hourly grids with known descriptors.
  Fall back to the existing sampler on gaps, mixed providers, unsupported
  seasonal settings or missing evidence. Extend the existing differential
  checks to those inputs and to wind and temperature rounding boundaries
  before exposing it to riders. Keeping two implementations of scoring
  rules creates maintenance and drift risk.
* **Revisit Wasm for high-volume searches or offline batches** if production
  profiles still point to this loop after the layout change. A Worker-side
  trial should separate cache hits, provider misses, step size, number of
  departures and response size. Compare CPU, wall p50/p95, memory, errors
  and cold starts on the same request mix. Require identical decisions and
  measure the incremental gain over the packed control.

The [Worker configuration](../api/wrangler.jsonc#L55) allows 5,000 ms of
CPU. [Cloudflare excludes waits for network, KV and database I/O](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)
from CPU time. Neither local elapsed time nor Node CPU establishes billing
or available headroom. Cloudflare's [timer guidance](https://developers.cloudflare.com/workers/runtime-apis/performance/)
also distinguishes local profiling from deployed Worker clocks. Use
invocation CPU metrics for a production trial.
