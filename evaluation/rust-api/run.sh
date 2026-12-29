#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ $# -gt 1 || (${1:-} != "" && ${1:-} != "--smoke") ]]; then
  echo "Usage: bash run.sh [--smoke]" >&2
  exit 2
fi
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo build --release --locked --lib --target wasm32-unknown-unknown
RUSTFLAGS="-C target-cpu=native" cargo build --release --locked --bin ride-batch
node bench.mjs "$@"
node --experimental-transform-types cpu.mjs "$@"
target/release/ride-batch > target/native.csv
if [[ $# -eq 0 ]]; then node summarize.mjs; fi
