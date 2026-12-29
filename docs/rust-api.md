# Ride On Rust Worker

Rust routes all 97 registered HTTP operations, enforces access and body limits,
and handles scheduled and queue events. The public contract stays at
`2026-12-29.2` with `comfort-v0.24`. The Worker uses the same domain, bindings,
database, forecast cache, cron schedule and queues. No migration is required.

## What runs where

* [Rust dispatch](../api/rust/src/lib.rs) uses a single
  [matchit radix tree](https://docs.rs/matchit/latest/matchit/) per isolate.
  The [operation table](../api/rust/src/router.rs) also supplies contract
  coverage. Production has no second HTTP router. The 21 OpenAPI descriptors
  remain in TypeScript for client generation.
* [Rust planning](../api/rust/src/planning.rs) reads selected route records
  with one ordered, owner-scoped query, handles tracking and preview rules,
  and builds recommendations and next-window responses. Score history,
  references, route imports, profiles, ride history, monitoring and Strava
  jobs use Rust with parameterized D1 queries. Related writes use
  [D1 batches](https://developers.cloudflare.com/d1/worker-api/d1-database/)
  to keep existing transaction and concurrency guarantees.
* [Scoring](../api/rust/src/scoring.rs) packs each forecast site once and
  reuses it for a batch of departures. Ranking and detailed evidence share
  the same numerical implementation. Direction projections and temperature
  lookups are reused across slots. GPX geometry, route overlap, activity
  matching, road moisture and ground evidence calculations also run in Rust.
  The learning model updates sufficient statistics incrementally instead of
  refitting each prefix from scratch.
* [Cloudflare runs Rust via WebAssembly](https://developers.cloudflare.com/workers/languages/rust/).
  A [Worker adapter](../api/src/worker/) loads one precompiled release module
  and supplies request-local references. This keeps large route and weather
  objects out of repeated JSON serialization. It also avoids introducing a
  second service, network hop or new database.
* This is a mixed-language deployment. [Better Auth](https://better-auth.com/docs/introduction)
  remains the TypeScript provider. Rust checks the allowed path, method and
  session requirements before the [SDK handler](https://better-auth.com/docs/installation)
  processes OAuth, passkeys and sessions. The MCP SDK and Web Crypto run in
  the same Worker. TypeScript also handles schema validation, provider
  requests and cache formats, forecast coordination, time zones, parts of
  recommendation preparation and presentation, page templates and push
  delivery. The Rust API passes typed arrays for numerical work and JS
  references for SDK objects through [wasm-bindgen](https://wasm-bindgen.github.io/wasm-bindgen/).
  The [bridge](../api/rust/src/bridge.rs) uses property names for host calls.
  Exercise changes to either side with the integration tests.

The [earlier experiment](rust-api-comparison.md) tested a narrower scoring
loop. These results compare the full replacement to the
[production source](https://github.com/barclayd/ride-on/commit/305657de7263f959b0308de240454fdefcd8f224)
on an Apple M4 Max with Node 25.6.1, Bun 1.5.0 and Rust 1.91.1.

## Local Worker results

Each run used isolated Workers, migrated D1 and KV, the same synthetic GPX
uploads, and mocked Apple Weather. Both implementations saw identical route
IDs. Each pair alternated which Worker handled the request first. A second
run reversed Worker creation order. The timer includes dispatch, response
body consumption and storage. The harness also validates documented
responses. Mock forecast calls warmed the caches outside the measured
rounds. No measured request called a provider. We compared the complete
parsed JSON on each warm request after replacing generated tracking references
and recommendation IDs with placeholders.

| Workload | TypeScript median | Rust Worker median | Reduction | TypeScript p95 | Rust Worker p95 | Rust faster |
|---|---:|---:|---:|---:|---:|---:|
| Health | 1.25 ms | 0.55 ms | 56.0% | 5.39 ms | 0.91 ms | 233/240 |
| Library, 12 routes | 23.07 ms | 13.01 ms | 43.6% | 27.20 ms | 15.70 ms | 60/60 |
| Steady, 3 routes | 61.80 ms | 46.00 ms | 25.6% | 88.69 ms | 50.82 ms | 60/60 |
| Steady, 12 routes | 286.61 ms | 218.51 ms | 23.8% | 315.58 ms | 243.41 ms | 60/60 |
| Varied, 3 routes | 77.45 ms | 59.39 ms | 23.3% | 108.19 ms | 66.96 ms | 59/60 |
| Varied, 12 routes | 384.60 ms | 301.54 ms | 21.6% | 410.00 ms | 325.97 ms | 58/60 |
| Varied, dense display | 378.06 ms | 277.60 ms | 26.6% | 413.60 ms | 309.90 ms | 60/60 |

[Raw paired timings](../evaluation/rust-api/results/worker-rewrite.csv)
include both runs. The percentage compares medians. The last column counts
paired wins. p95 uses the nearest rank. The 3-route workload searches one day
and 36 departures. The 12-route workload searches five days and 720 departures.
Dense display evaluates 1,380 starts and skips tracking writes, so compare
implementations within a row. Timing includes changes to D1 round trips,
algorithms and parsing as well as the language change. These local sequential
measurements cannot predict production capacity, cold starts, provider wait
times or concurrent edge latency.

## Scoring CPU

The [scoring benchmark](../api/scripts/scoring-benchmark.mjs) measures
main-thread CPU in Node, including packing, preparing sites, ranking, scoring
detailed winners and merging days. It excludes HTTP, storage and external
providers. Each case used four warm-up pairs and 15 measured pairs with
alternating order. Full JSON matched the old engine and merge function.

| Scenario | Departures | TypeScript | Rust path | Reduction |
|---|---:|---:|---:|---:|
| Steady, 3 routes | 36 | 12.44 ms | 9.05 ms | 27.2% |
| Steady, 12 routes | 720 | 115.58 ms | 73.65 ms | 36.3% |
| Varied, 3 routes | 36 | 17.22 ms | 12.14 ms | 29.5% |
| Varied, 12 routes | 720 | 181.56 ms | 124.19 ms | 31.6% |
| Varied, dense display | 1,380 | 225.14 ms | 137.74 ms | 38.8% |
| Irregular, seasonal | 69 | 18.63 ms | 12.58 ms | 32.4% |

## Reproduction

Run from `api/` with Rust, Bun and Node installed. The build script checks
the CLI archive against a pinned SHA-256 digest on macOS and Linux and
uses the locked Cargo graph. Generated files are ignored under
`rust/target/`. Wrangler rebuilds on deployment. Node and Bun tests read
the same generated files from disk.

```sh
bun install --frozen-lockfile
rustup target add wasm32-unknown-unknown
bun run check
bun run build:check

mkdir -p rust/target/baseline
git archive 305657de7263f959b0308de240454fdefcd8f224:api/src | tar -xf - -C rust/target/baseline
node scripts/worker-parity.ts rust/target/baseline
node scripts/worker-benchmark.mjs rust/target/baseline 30 --reverse
node scripts/worker-benchmark.mjs rust/target/baseline 30
node --experimental-transform-types scripts/scoring-benchmark.mjs rust/target/baseline 15
bun scripts/benchmark-ride-learning.ts rust/target/baseline
```

The [comparison script](../api/scripts/worker-parity.ts) checks response
status, bodies and selected headers for all registered operations, malformed
inputs, media types, anonymous and signed-in access, CORS, HEAD and selected
Better Auth requests. All 338 comparisons matched. The 373 local integration
tests exercise stateful flows with synthetic sessions, real migrations and
mock upstreams. These checks do not cover every possible input or live
provider configuration.

The release module was about 980 KiB. Wrangler reported 4,664 KiB compressed
for the complete package. CI starts that package with fresh D1 and checks
public and protected endpoints. Deployment verifies the exact Git revision
and quota-free access checks. Monitor exceptions, CPU and request percentiles
on real traffic before using these figures for capacity planning. The previous
Worker version remains compatible with the same storage if rollback is needed.
