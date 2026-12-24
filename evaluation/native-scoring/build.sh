#!/usr/bin/env bash
set -euo pipefail
mkdir -p target/deploy
bun fixture.ts
cargo run --locked --release -- pack
cargo build --locked --release --lib --target wasm32-unknown-unknown
node verify.mjs
bash build-linux.sh "$@"
cp target/wasm32-unknown-unknown/release/native_scoring.wasm target/{small,large}.bin worker.js Dockerfile target/deploy/
