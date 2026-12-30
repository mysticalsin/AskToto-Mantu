# Vendored: TinyASR

| | |
|---|---|
| Project | TinyASR, on-device speech recognition, by Telegram |
| Source | https://github.com/dkaraush/tinyasr |
| Commit | `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (2026-12-29) |
| Licence | Apache-2.0 (`vendor/tinyasr/LICENSE`) |
| Taken | `src`, `include`, `LICENSE`, `Cargo.toml`. No models, no web or wasm build, no tools |

The vendored files are not edited. `SHA256SUMS` lists every one; `node scripts/check-tinyasr-vendor.mjs` fails on a
changed, added or removed file, and runs before every build of the addon.

To update: copy the same four items from one new commit (Apache-2.0 only: earlier releases had another licence), write
`SHA256SUMS` again (`cd vendor/tinyasr && find . -type f | LC_ALL=C sort | sed 's#^\./##' | xargs shasum -a 256`),
change the commit here and in `src/core.rs`, and repeat the review below.

## How it is built

The wrapper (`src/`) uses the library's safe Rust API. The `c-api` feature is off, so `src/ffi.rs` and
`src/lid/ffi.rs` (the C entry points, which trust pointers and lengths) are not compiled. The library has no
dependencies. The wrapper's release profile unwinds on panic, and every call into the library is inside
`catch_unwind`; the upstream profile (`panic = "abort"`) does not apply to a dependency.

## Review of unsafe code that touches model bytes or audio lengths (2026-12-30)

Read by eye at the commit above. It is not an audit of all of `kernels.rs` (about 6,000 lines), and nothing was fuzzed
beyond the damaged and random inputs in `src/tests.rs`.

- **Reading model files is safe Rust.** `model.rs` (the recognizer), `onnx.rs` and `vad.rs` (the voice detector) and
  the reader in `lid/mod.rs` (the language detector) contain no `unsafe`. Lengths are checked against the file before
  data is taken, sizes are multiplied with overflow checks, and the ONNX reader limits how deep subgraphs nest.
- **Audio is handled in safe Rust** (`file.rs`, `lid/mod.rs`, `vad.rs`) until it has become matrices. The wrapper
  also refuses windows that are empty, longer than 30 s or not finite.
- **`kernels.rs`, `lid/gemm.rs`** hold the SIMD arithmetic. Sampled: each `unsafe` block read states why it is in
  bounds and is preceded by an `assert!` on the slice lengths; the quantized weights built from file data assert the
  group shape (`Quant::new`: group a multiple of 16 that divides the row), and the loaders only build them when the
  file's shapes satisfy it. The instruction set is chosen from what the processor reports.
- **`par.rs`** erases the lifetime of a closure to hand it to its own worker threads; the caller waits for every worker
  before returning, also when unwinding.
- **`compat.rs`** and `no_std_runtime.rs` are compiled only without `std`.

## What remains

- A file crafted to ask for an enormous allocation, or to recurse without end, would end the process: that cannot be
  caught. The app loads only files whose size and SHA-256 it has checked, in the speech process, not in the main one.
- The language detector accepts a header with a zero width and then panics on the first call. That is caught.
- The library reads a few environment variables that change its arithmetic or decoding (`TINYASR_*`, `INT8_DOT`,
  `MAX_SYMBOLS`). The app does not set them.
