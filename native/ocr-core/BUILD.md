# On-device OCR addon builds

The loader asks for `ocr-core.<platform>-<arch>.node`. Rust is used only when that file is a built
addon for the running target. A missing or invalid file keeps the system engine, and diagnostics
name which engine is active.

This Mac can build a target only when that Rust std is already installed. The build script does not
download a target std or an addon. On a CI runner, `scripts/ci/build-ocr-core-target.sh` installs the
target std and then runs the same script with `--online`.

darwin-arm64, from a Mac that already has the aarch64 std:

```
cargo build --release --target aarch64-apple-darwin --manifest-path native/ocr-core/Cargo.toml
node scripts/build-ocr-core.mjs --target darwin-arm64
```

darwin-x64, from a Mac that already has the x86_64 std (this checkout does not; CI builds it):

```
cargo build --release --target x86_64-apple-darwin --manifest-path native/ocr-core/Cargo.toml
node scripts/build-ocr-core.mjs --target darwin-x64
```

win32-x64, from Windows x64 (the linker is not on this Mac; CI builds it):

```
cargo build --release --target x86_64-pc-windows-msvc --manifest-path native/ocr-core/Cargo.toml
node scripts/build-ocr-core.mjs --target win32-x64
```

The node script runs that cargo command, aligns a Mach-O, and copies the addon only after the bytes
match the target. A failed or missing toolchain writes no file.
