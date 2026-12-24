#!/usr/bin/env bash
set -euo pipefail
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
if [[ "${1:-}" == "--mimalloc" ]]; then
  export CRATE_CC_NO_DEFAULTS=1 CFLAGS_x86_64_unknown_linux_musl="-O3 -fPIC"
  export CC_x86_64_unknown_linux_musl="zig cc -target x86_64-linux-musl"
  export AR_x86_64_unknown_linux_musl="zig ar"
  set -- --features alternative-allocator
fi
cargo build --locked --release --target x86_64-unknown-linux-musl "$@"
cp target/x86_64-unknown-linux-musl/release/native-scoring target/deploy/
