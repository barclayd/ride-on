# Native Rust and Wasm on Cloudflare

The experiment compares the same Rust recommendation engine in a Worker
and a [four-vCPU Cloudflare Container](https://developers.cloudflare.com/containers/platform/limits/).
It has no production bindings. The [earlier experiment](../../docs/rust-scoring.md)
ran only the temperature charts in a local container.

## Results

**Prefer Wasm inside the Worker for these interactive searches.** The native
engine scaled to four threads with mimalloc. The extra request and transfer
through the Durable Object and container outweighed the compute saving.
Native is worth revisiting for background batches where multiple searches
can reuse data in the container and return a smaller result.

Each deployment ran 36 measured rounds per workload after a warm-up round.
The client alternated workload order and rotated the six modes. The edge
reported LHR throughout. All requests were sequential. Each run used a new
deployment, so the difference between deployments cannot be attributed
solely to the allocator. [Warm observations](results.csv) include the
per-round client latency in ms and native stage timings in µs.

### Client time in milliseconds

Each cell shows the median followed by p95. The small search covers three
routes, one day and 36 departures. The large search covers 12 routes, five
days and 720 departures.

| Deployment | Search | Ping | Wasm | Native 1 | Native 2 | Native 4 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| musl | Small | 34.8 / 124 | 39.6 / 250 | 105.6 / 322 | 96.6 / 299 | 92.1 / 369 |
| musl | Large | 34.9 / 255 | 99.3 / 347 | 295.2 / 529 | 291.7 / 493 | 285.1 / 535 |
| mimalloc | Small | 35.3 / 333 | 44.0 / 151 | 139.7 / 337 | 140.5 / 423 | 136.0 / 400 |
| mimalloc | Large | 40.1 / 274 | 133.0 / 320 | 257.0 / 450 | 258.2 / 507 | 228.7 / 420 |

The first native small requests, including container startup, took 529 ms
and 1,097 ms respectively. These are individual observations. The ping
tails show substantial network variation, so small differences between
thread counts in client time are inconclusive.

### Processing time in milliseconds

Native cells show median scoring time followed by median total processing
time including decoding and JSON encoding. Wasm is an estimate of total
processing time using the paired batches described below.

| Deployment | Search | Wasm estimate | Native 1 | Native 2 | Native 4 |
| --- | --- | ---: | ---: | ---: | ---: |
| musl | Small | 3.24 | 7.69 / 8.91 | 7.62 / 8.86 | 8.25 / 9.51 |
| musl | Large | 64.73 | 148.08 / 165.68 | 129.49 / 147.29 | 138.72 / 156.79 |
| mimalloc | Small | 4.77 | 2.49 / 3.16 | 1.78 / 2.32 | 1.12 / 1.63 |
| mimalloc | Large | 92.32 | 44.28 / 52.98 | 23.35 / 31.72 | 12.31 / 21.65 |

In the second deployment the large search scored **3.6 times faster** at
four threads than one. Including decoding and encoding reduced the speedup
to 2.4 times. At four threads JSON encoding alone took a median 9.01 ms.
The client still waited about 96 ms longer for native than for Wasm.

## What runs in Rust

The workload uses the complete scoring path for one `comfort-v0.23` profile
at [6dec293](https://github.com/barclayd/ride-on/commit/6dec293).
Each runtime receives the same packed route legs, hourly forecasts, solar
times, local midnights, climate observations and scoring inputs. Rust finds
the common daylight window, generates departures, checks location coverage,
samples the weather along each ride and interpolates temperatures. It scores
all five weather factors, heat, climbing, distance and wind assistance,
evaluates the effect of making each factor ideal, applies the gust standard
and ranks departures. It computes hourly summaries, then builds wind
stretches, temperature charts and forecast evidence for the top four starts
per route and day. The final pass merges days and ranks routes.

The fixture uses synthetic 100 km GPX rides, 201 legs per ride, hourly Apple
Weather test data, a 20 km/h pace and half-hour starts on 10–14 October 2026
in Europe/London. The profile fixes high cold sensitivity, flatter routes,
80–120 km distance, both tailwind preferences and a 30 km/h gust limit.
All forecasts and elevations are available. Seasonal adjustments, recent
rides and road drying are off. This port assumes those settings and complete
inputs. It omits other providers, missing-data fallbacks, API prose and
metadata. GPX import, normalisation, solar and climate lookup, storage,
API authentication and external weather requests are outside the scoring timer.

The TypeScript reference retains all departures for verification. The local
check compares every score, factor, gain, standards decision, ordering and
selected numeric ride detail against `recommendRides` and `mergeDays`.
Native Rust at 1, 2 and 4 threads must produce exactly the Wasm output bytes.
The deployed Worker hashes each result and the client checks it against
those reference bytes. The benchmark returns extra score diagnostics for
all departures, so its payload differs from a production API response.

## Timing method

Two isolated deployments used the default Linux musl allocator and mimalloc
respectively. The second changed the native allocator to test thread scaling.
Host placement and load can vary between deployments. Compare thread counts
within a run. The main thread processes one chunk of route-day jobs, and
scoped threads process the others. Three routes on one day allow at most
three concurrent jobs even with a four-thread limit.

Both paths start with a fixture bundled into the Worker. The native path
sends it through a single Durable Object to the container and returns the
entire encoded result to the Worker. The small case transfers 100,350 bytes
in and 82,411 out. The large case transfers 1,324,144 in and 1,648,975 out.
The client receives only the digest and instrumentation. Its stopwatch
includes the client network, Worker, any container hop and result hashing.
A ping to the same Worker provides a network baseline. Native timers use
Rust `Instant` after receipt of the body and before writing the response.
They include thread creation and joining in scoring.

[Worker clocks advance on I/O](https://developers.cloudflare.com/workers/runtime-apis/performance/).
The Wasm estimate uses paired single and repeated requests. For each round
subtract the single latency from the 101-call small or 11-call large latency
and divide by 100 or 10. Each call copies, decodes, scores and serialises.
Only the final result is hashed. The median difference estimates incremental
wall time and can include network noise. Billed CPU time was outside this experiment.

## Reproduce locally

Run from this directory with the API dependencies installed. The runs used
Rust 1.91.1, Bun 1.5.0, Node 25.6.1 and Wrangler 4.149.0. The optional
mimalloc build uses Zig 0.14.1 on PATH for cross-compiling the C dependency.

```sh
rustup target add wasm32-unknown-unknown x86_64-unknown-linux-musl
bash build.sh
# Or use the second allocator
bash build.sh --mimalloc
```

## Repeat on Cloudflare

This part creates billable resources. Use Docker and an authenticated
Wrangler account with Containers enabled. Run each deployment separately.
The benchmark only accepts authenticated POSTs for two fixed fixtures. It
uses a random Worker name, a secret outside the Docker context, one container
instance, a stop request in the client's cleanup block and a 90 second
inactivity alarm. Do not expose the fixture server directly.

```sh
w=../../api/node_modules/.bin/wrangler
cfg=target/deploy/wrangler.json
node prepare.mjs
"$w" deploy --config "$cfg" --dry-run
"$w" deploy --config "$cfg" --secrets-file "$PWD/target/token.json"
# Use the workers.dev URL printed by deploy and the matching allocator
node measure.mjs "$ORIGIN" mimalloc
node report.mjs
```

Use `musl` for the default build. Wait for the URL to propagate before
measuring. The client refuses to append to an existing sample file.
Archive `target/samples.jsonl` after each run. On completion or interruption,
delete only the generated Worker, application ID and image tag shown for
that deployment. Check both lists again after registry propagation.

```sh
name=$(node -p "require('./$cfg').name")
"$w" delete "$name" --config "$cfg"
"$w" containers list
"$w" containers images list
"$w" containers delete "$APPLICATION_ID"
"$w" containers images delete "$IMAGE_AND_TAG"
"$w" containers list
"$w" containers images list
unlink target/token.json
unlink "$cfg"
```
