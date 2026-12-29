# Rust scoring and native containers

See the [current API comparison](rust-api-comparison.md) for the Rust,
packed JavaScript and TypeScript benchmarks against `comfort-v0.24`.

The [full scoring benchmark on Cloudflare](../evaluation/native-scoring/README.md)
compares one, two and four native threads with the same Rust engine in Wasm.

**Keep the HTTP API in TypeScript.** A larger Rust module inside the Worker
is worth testing for multi-day searches. Moving the temperature calculation
to a separate native container gave no clear advantage on the warm request.

The [first experiment](scoring-performance.md) moved two small loops into
WebAssembly. This follow-up re-ran that prototype as a control and optimised
the work around those loops. All variants reuse parsed timestamps. All tests
used the original `comfort-v0.22` code at [`056aa8d`](https://github.com/barclayd/ride-on/commit/056aa8dff1dc7af7aa492c903578af34085b3cf4)
to keep the comparison consistent. The subsequent `comfort-v0.23` changes
to seasonal temperature are outside these measurements.

## Warm medians

Six runs per variant, rotating which ran first. The one-day plan covers three
routes and 36 departures. The five-day plan covers 12 routes and 720 departures.

| Implementation | Engine, 1 day | Engine, 5 days | Full request, 1 day | Full request, 5 days |
| --- | ---: | ---: | ---: | ---: |
| Previous Rust/Wasm prototype | 46.2 ms | 913.5 ms | 208.1 ms | 1,551.6 ms |
| Combined Rust scoring calls | 43.5 ms | 855.7 ms | 206.1 ms | 1,523.9 ms |
| Combined calls and local-time reuse | 34.1 ms | 662.0 ms | 197.3 ms | 1,353.1 ms |
| Same, with Rust/Wasm charts | 24.3 ms | 500.3 ms | 183.2 ms | 1,169.3 ms |
| Same, with native Linux charts | 27.9 ms | 506.1 ms | 196.1 ms | 1,173.8 ms |
| Updated TypeScript control | 28.5 ms | 596.7 ms | 194.1 ms | 1,310.0 ms |

The new Worker prototype reduced five-day engine time by **45%** and full
request time by **25%** relative to the previous Rust prototype. The same
changes reduced one-day request time by **12%**. The five-day request was
about **11%** quicker than the updated TypeScript control. These differences
include changes to the algorithms, data layout and allocation.

## What helped

1. **Combine the scoring calls.** The original Rust calls and their wrappers
   accounted for 6.2% of a local engine CPU profile. One call per candidate
   now calculates the six weather scores, precipitation and wind summaries
   for the whole ride and each hour. It reuses wind vectors and preserves the
   addition order and V8 maths functions needed for rounding.
2. **Reuse the local time.** Computing the ride's temperature chart accounted
   for 35% of engine samples, including repeated time-zone conversions.
   TypeScript caches the local hour by zone and exact millisecond within a
   request. Every ride still applies its own climate values. This step saved
   about 194 ms on the five-day engine run.
3. **Batch the charts.** Rust processes all selected departures together.
   It searches sorted readings for each section's time range, checks gaps
   and calculates the weighted mean and extrema. The Worker passes only the
   required readings and their neighbours, then formats the returned points.
   The five-day batch sent 490,488 bytes and returned 190,080 bytes.

The TypeScript control combines score calculations, reuses local times and
indexes the sorted samples. It retains the original chart assembly. The
native variant keeps scoring in Wasm and sends only the chart batch to Linux.
The comparison does not measure a complete rewrite or a native scoring service.

## Where native Rust runs

[Workers run Rust via WebAssembly](https://developers.cloudflare.com/workers/runtime-apis/webassembly/).
[Cloudflare Containers](https://developers.cloudflare.com/containers/) can run
a native Linux binary on the Workers Paid plan. A Worker reaches the container
through a Durable Object. The [container lifecycle guide](https://developers.cloudflare.com/containers/concepts/architecture/)
specifies `linux/amd64` and describes typical cold starts of 1–3 seconds.
Keeping an instance warm has [running costs](https://developers.cloudflare.com/containers/platform/pricing/).

With the five-day input already packed, 20 alternating local runs gave
**6.98 ms** for the batch in Wasm and **11.23 ms** via a warm container,
including dispatch and reading the result. Inside the container, decoding,
calculation and encoding took a median **4.02 ms**. A native-only timer
misses the cost of crossing the process boundary.

Both builds used the same Rust chart source. The timings used a one-vCPU
Linux ARM64 container on Docker Desktop on an M4 Max. A local Miniflare service
binding forwarded the batch over loopback. The Linux AMD64 build passed the
varied-weather comparison under emulation and was excluded from timings.
Cloudflare placement, networking, startup and billing were never measured.
The five-day full request medians differed by less than 5 ms between Wasm and
native, well inside the variation between runs.

## Checks and limitations

The local harness used mocked forecasts and local D1 and KV. Engine runs
replayed in-memory daily comparisons, including chart construction. Full
responses matched after normalising generated recommendation IDs and
references. A varied-weather run also checked intermediate scores and
summaries. Another 192 synthetic charts matched the TypeScript reference
across missing readings, section boundaries and time-zone transitions.

The sequential prototype uses scratch buffers and mutable state for one
request at a time. Before adoption, isolate concurrent requests, bound the
batch sizes, test all weather providers and recheck the latest seasonal model.
A deployed comparison should separate Worker CPU, cold starts and end-to-end
latency with both warm and cold forecast caches.
