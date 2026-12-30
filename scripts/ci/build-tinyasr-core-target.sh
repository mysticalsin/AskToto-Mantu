#!/bin/bash
# Build one TinyASR speech addon.
# Outside CI this never downloads: a missing Rust target std exits 2 from the node script.
# In CI it installs that target std, then builds. It never fetches a prebuilt addon.
set -euo pipefail
target="${1:?usage: build-tinyasr-core-target.sh <darwin-arm64|darwin-x64|win32-x64>}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"

case "$target" in
  darwin-arm64) triple=aarch64-apple-darwin ;;
  darwin-x64) triple=x86_64-apple-darwin ;;
  win32-x64) triple=x86_64-pc-windows-msvc ;;
  *) echo "unknown TinyASR target: $target" >&2; exit 1 ;;
esac

if [ "${CI:-}" = "true" ]; then
  export PATH="${HOME}/.cargo/bin:${USERPROFILE:-$HOME}/.cargo/bin:${PATH}"
  if ! command -v rustup >/dev/null 2>&1; then
    if [ "${OS:-}" = "Windows_NT" ]; then
      installer="${TEMP:-${TMPDIR:-/tmp}}/rustup-init.exe"
      curl --proto '=https' --tlsv1.2 -fsSL -o "$installer" \
        https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe
      "$installer" -y --default-toolchain stable --profile minimal --target "$triple"
    else
      curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | \
        sh -s -- -y --default-toolchain stable --profile minimal --target "$triple"
    fi
    export PATH="${HOME}/.cargo/bin:${USERPROFILE:-$HOME}/.cargo/bin:${PATH}"
  fi
  (cd native/tinyasr-core && rustup target add "$triple")
  exec node scripts/build-tinyasr-core.mjs --target "$target" --online
fi

exec node scripts/build-tinyasr-core.mjs --target "$target"
