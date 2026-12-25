# Métis Live Screen Intelligence Architecture & Open-Source Audit

## 1. Objective & Hardware Envelope

Target hardware: **4 CPU cores, 8 GB RAM, no dedicated GPU required**, macOS and Windows, integrated natively inside the existing Métis Electron application (shared backbone for both the **Capture screen** button and in-meeting **Summarize screen**).

## 2. Phase 0 Codebase Audit (Reused vs Added)

Métis already ships high-performance, isolated capture and OCR primitives that we **reuse directly** instead of duplicating:
- Off-main Rust N-API OCR crate: `native/ocr-core/` (Apple Vision on macOS, WinRT `Windows.Media.Ocr` on Windows) running inside dedicated `utilityProcess` (`src/main/ocr-frame-host.ts` / `src/main/infra/process/ocr-frame-parent.ts`).
- Perceptual luma tile fingerprinting & frame encoding: `src/main/features/screen-ocr/frame-fingerprint.ts`, `frame-encode.ts`, `screen-ring.ts`, `screen-layout.ts`.
- Capture admission, privacy revocation, and multi-monitor fallback: `src/main/features/screen-observation/screen-observation.ts`, `src/main/screen-preprocess.ts`.
- Universal signed macOS helper with `AXUIElement` support: `native/mac-helper/main.swift`.

New unified subsystem (`src/main/features/screen-intelligence/`):
- `privacy.ts`: Sensitive app, incognito/private window, and password-control (`AXSecureTextField` / `IsPassword`) exclusions.
- `adaptive-scheduler.ts`: Adaptive `0.2 FPS` (idle, 5000ms) / `1 FPS` (normal, 1000ms) / `2 FPS` max (active, 500ms) scheduler with event-triggered capture, single-flight drop-oldest backpressure, and CPU/RAM throttling.
- `accessibility-layer.ts`: Accessibility-first extraction + coverage evaluator (skips pixel OCR when native AX/UIA yields rich structured text on non-visual apps; fuses AX + OCR on slides/charts/canvas).
- `context-delta.ts`: Incremental screen-state & Context Delta Engine stripping transient noise (clock ticks, cursor blips) and injecting compact recent deltas into both Capture Screen and Summarize Screen prompts.
- `screen-event-store.ts`: Bounded local SQLite store using Node 22 built-in `node:sqlite` (`DatabaseSync`, zero native C++ addon bloat, 500-event / 24h cap, zero raw screenshots stored, instant wipe on Private View).
- Blank-screen stall fix in `src/main/features/screen-ocr/host.ts`: when off-main Rust `ocr-core` cleanly confirms a text-free frame, return immediately instead of falling through to the 8-17s macOS helper fallback.

## 3. Phase 1 Open-Source Evaluation & Dependency License Manifest

| Component | Repository | License | Evaluation & Integration Decision |
|---|---|---|---|
| **Screenpipe** | `github.com/screenpipe/screenpipe` | MIT / Apache-2.0 | **Reference patterns only (not bundled).** Screenpipe's full daemon uses ~0.5-3 GB RAM and duplicates Métis's existing ScreenCaptureKit / WGC + Electron permissions + Rust `ocr-core`. We adopt its event-driven capture + AX-first + SQLite delta architecture directly inside Métis at a fraction of the RAM. |
| **RapidOCR / RapidOCRLite** | `github.com/RapidAI/RapidOCR`, `github.com/RapidAI/RapidOCRLite` | Apache-2.0 | **Deferred (benchmarked vs native `ocr-core`).** Shipping ONNX Runtime + PP-OCR detection/recognition models adds ~250-700 MB runtime RAM + installer weight. Métis's native Rust `ocr-core` (Apple Vision / WinRT OCR in `utilityProcess`) already runs in **41-103 ms** on live desktop frames at ~25 MB utility RAM with zero extra model weights. Keep RapidOCR as an optional Linux/fallback path only if ever needed. |
| **Moondream 0.5B** | `github.com/m87-labs/moondream` | Apache-2.0 | **Optional / disabled by default on 8 GB devices.** Quantized 0.5B needs ~375 MB download and ~816 MB runtime RAM and warns of limited general visual reasoning. Keeping it opt-in + unloaded on idle / disabled under memory pressure preserves >2 GB OS headroom on 8 GB machines. |
| **Node.js `node:sqlite`** | Built into Node 22.22.3 / Electron 43.10.1 | MIT (Node) / Public Domain (SQLite) | **Adopted.** Zero extra native bindings, identical cross-platform WAL SQLite on macOS arm64/x64 and Windows x64. |
| **Métis `ocr-core`** | Internal `native/ocr-core` (`napi`, `objc2-vision`, `windows`) | MIT / Apache-2.0 deps | **Primary OCR engine.** Runs strictly off main thread in `utilityProcess`. |

## 4. Resource Budget (Target: 4 Cores / 8 GB RAM)

- Idle CPU target: `< 3%` average (adaptive 0.2 FPS + luma fingerprint skip)
- Active capture CPU target: `< 10%` average without VLM inference
- Capture latency target: `< 150 ms`
- OCR latency target: `< 500 ms` (live `audit.log` on macOS arm64 measured **41-103 ms** via off-main `ocr-core`)
- Change detection target: `< 100 ms`
- Memory safety: bounded single-flight queue (size 1), max 12 in-memory deltas, max 500 SQLite rows, zero raw screenshots persisted.

## 5. Reproducible Benchmarks

The script that produced these figures, `scripts/bench-live-screen-intelligence.mjs`, was removed from this repository on 2026-12-16.

Recorded run (`darwin-arm64`, Node `v22.22.3`):
- Change detection (64x36 luma diff): `0.010 ms` mean / `0.047 ms` p95 (target `< 100 ms`)
- Context Delta diff (100-line screen): `0.008 ms` mean / `0.010 ms` p95 (target `< 20 ms`)
- SQLite WAL insert + rolling prune (500-row cap): `0.029 ms` mean / `0.058 ms` p95 (target `< 10 ms`)
- SQLite history search query: `0.009 ms` mean / `0.010 ms` p95 (target `< 10 ms`)
- Live off-main Rust `ocr-core` (`audit.log` on `Metis QA.app`): `41-103 ms` typical desktop frames (target `< 500 ms`)
- Benchmark heap overhead: `4.5 MB`
