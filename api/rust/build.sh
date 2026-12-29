#!/usr/bin/env bash
# Keep the code generator in lockstep with the Rust dependency. CI and
# developer machines use the same checked archive without a global install.
set -euo pipefail
cd "$(dirname "$0")"
version=0.2.131
target=wasm32-unknown-unknown
bindgen="target/tools/$version/wasm-bindgen"
if [[ ! -x "$bindgen" ]]; then
  case "$(uname -sm)" in
    "Darwin arm64") host=aarch64-apple-darwin; sha=b3aa94863df5fda275ba85dd57b3efbe594adf3112d2c21b869d6621da964c0a ;;
    "Darwin x86_64") host=x86_64-apple-darwin; sha=562673e35c0bb5932bcf1ee24596156ad6a4e061f6e8661aea9ad93751626dcf ;;
    "Linux x86_64") host=x86_64-unknown-linux-musl; sha=98086fb6ceb07d67906c476c7d1ea86fa1a0c6b8ccf5d1023acdaf7088fec862 ;;
    "Linux aarch64") host=aarch64-unknown-linux-musl; sha=7fee020e871fe4dc66dbda572e7a12f3d7d8178e026f7f287802d0c44daf5b42 ;;
    *) cargo install wasm-bindgen-cli --version "=$version" --locked --root "target/tools/$version"
       host=""; bindgen="target/tools/$version/bin/wasm-bindgen" ;;
  esac
  if [[ -n "$host" ]]; then
    archive="wasm-bindgen-$version-$host"
    dir="$(dirname "$bindgen")"
    mkdir -p "$dir"
    curl -fsSL --retry 3 "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$version/$archive.tar.gz" -o "$dir/cli.tar.gz"
    echo "$sha  $dir/cli.tar.gz" | shasum -a 256 -c -
    tar -xzf "$dir/cli.tar.gz" --strip-components=1 -C "$dir" "$archive/wasm-bindgen"
  fi
fi
cargo build --locked --lib --target "$target" --release
out=$(mktemp -d target/generated.XXXXXX)
trap 'rm -rf "$out"' EXIT
"$bindgen" "target/$target/release/ride_api.wasm" --target web --out-dir "$out" --out-name ride
mkdir -p target/worker
mv -f "$out"/* target/worker/
