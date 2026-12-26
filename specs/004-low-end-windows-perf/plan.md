# Implementation Plan: Métis runs well on low-end Windows laptops

**Branch**: `fix/low-end-windows-perf` | **Date**: 2026-12-16 | **Spec**: [spec.md](spec.md) | **Research**: [research.md](research.md)

## Summary

Remove the main-thread PowerShell freezes on Windows, make the existing device tier reach the renderer and switch
off the expensive visuals, caches and background work on low-end machines, replace the box-filter resampler with a
band-limited one, and get the Rust ontology engine built and checked in CI. No new language, toolchain, setting or
outbound host.

## Technical Context

**Language/Version**: TypeScript 5 (Electron main, preload, renderer), Rust (existing `native/ontology-engine`)
**Primary Dependencies**: Electron, React, Vitest; no new dependency
**Storage**: N/A
**Testing**: Vitest in GitHub Actions only (D-28); `npx tsc --noEmit -p tsconfig.{node,web,tests}.json` locally
**Target Platform**: Windows 10/11 x64 first, macOS unchanged in behaviour except where the tier says so
**Project Type**: desktop app (Electron)
**Performance Goals**: 0 main-thread PowerShell spawns after the first identity read; idle orb <= 30 fps on low tiers;
resampler alias rejection >= 40 dB above 9 kHz
**Constraints**: realtime audio thread: no allocation in `write()`, self-contained class source (stringified into four
worklets), exact duration; main bundle has no dynamic `import()`
**Scale/Scope**: about 15 source files, each with its existing test file

## Constitution Check

| Rule | Status |
|---|---|
| I. Specs live with code | Spec folder `specs/004-low-end-windows-perf/`; area specs updated in the close phase |
| II. Process boundaries | Tier reaches the renderer through the existing `metisPerf` preload object built from argv; no new IPC channel, no dynamic import in main |
| III. One source, two platforms | Runtime branches on tier and `process.platform`; macOS behaviour changes only through the tier |
| IV. Private data | No meeting content in tests (synthetic tones and fixtures only) |
| V. Security controls | Licence identity still hardware-derived; the memo only removes repeat reads. Reaper still runs when records exist |
| VI. Real behaviour only | No mock metrics; measurements on real hardware recorded as `BLOCKED_EXTERNAL` |
| VII. One UI | No new UI; the `low` quality tier already exists and is designed |
| VIII. Quality gates | Tests first (committed before code), typecheck locally, suites in CI |

No violation, no complexity tracking needed.

## Design decisions

1. **Identity memo (FR-012)**: cache `readHardwareIdentity(platform)` result in a module-level map keyed by platform;
   export a test-only reset. Hardware serial and model do not change while the process lives.
2. **Reaper order (FR-013)**: resolve `productionLlamaRealpath()` and read the registry records first; return before
   `getProductionProcessInfo()` when either is empty.
3. **Tier to renderer (FR-002)**: main computes the tier once (`computeLowResourceProfile`), passes
   `--metis-device-tier=<tier>` in the overlay window's `webPreferences.additionalArguments`; `metisPerfFlags()` parses
   it and the preload exposes it as `window.metisPerf.deviceTier`. Renderer helpers read it and fall back to today's
   `navigator` heuristic when absent (other windows, tests).
4. **Renderer low tiers (FR-001, FR-014)**: `decorative-frame-loop.ts` gains a low-end rung (rest 30 fps, active
   60 fps); `quality-tier.ts` returns `low` for `low-end` and `ultra-low-end`.
5. **Main low tiers (FR-003..FR-006)**: low-end profile gets disk/media cache caps; `applyLowSpecChromiumSwitches`
   applies every non-null field instead of returning on `!ultraLowSpec`. Reader gates add
   `powerMonitor.isOnBatteryPower()` on low tiers. OCR helper idle and ontology-engine idle read the profile.
6. **Resampler (FR-007)**: windowed-sinc (Kaiser or Blackman) band-limited interpolation evaluated at each 16 kHz
   output instant, cutoff about 7.2 kHz for downsampling and about 0.45 x source rate for upsampling, coefficients and
   history ring allocated once in the constructor, same output count per call as today (constant group delay added).
   Pure JS: Rust cannot run inside an AudioWorklet through N-API, and the loop costs about 1% of one core.
7. **PCM16 (FR-008)**: `Math.round` and clamp to [-32768, 32767].
8. **Partials on ultra-low (FR-009)**: worklet `processorOptions.skipPartials`; renderer sets it from the tier. Wave 2,
   after decision 3 lands.
9. **Rust ontology engine in CI (FR-010)**: wave 2. A `native-ontology` job on `windows-latest` and `macos-latest`
   runs `cargo test` and the build script, uploads the binary, and runs a parity check against the JS fallback on
   shared fixtures. Packaging stays off until the job is green twice. Needs CI minutes (blocked today).
10. **Go**: not used (spec clarification). No workload found that a Go sidecar would serve better than the existing
    Rust or Node workers.

## Waves

| Wave | Tasks | Files (disjoint per builder) |
|---|---|---|
| 1A | Identity memo, reaper order | `src/main/license/device.ts`, `src/main/infra/process/reaper.ts` and their tests |
| 1B | Tier to renderer, orb cadence, quality tier | `src/shared/perf-onboarding-compositor.ts`, `src/preload/index.ts`, overlay window creation in `src/main/index.ts`, `src/renderer/src/lib/decorative-frame-loop.ts`, `src/renderer/src/lib/quality-tier.ts`, renderer global types, tests |
| 1C | Low-end caches, OCR battery pause, OCR helper idle, ontology idle | `src/shared/device-budget.ts`, `src/main/low-spec-switches.ts`, `src/main/features/screen-ocr/reader-gates.ts`, `src/main/features/screen-ocr/ocr-frame-parent.ts`, `src/main/brain/ontology-engine.ts`, tests |
| 1D | Resampler, PCM16 rounding | `src/renderer/src/lib/pcm-format.ts`, `src/renderer/src/lib/whisper-worklet-src.ts` (Int16 only), `src/renderer/src/lib/listen-audio-channels.ts` (Int16 only), tests |
| 2 | Partials on ultra-low, CI native job, area-spec fold-in | after wave 1 |

## Verification

- Locally: three `tsc --noEmit` runs (build info redirected to `$TMPDIR`, since the sandbox cannot write
  `node_modules/.cache`).
- CI: tests-only commit pushed first (fail-first evidence), then implementation commit; Windows, macOS and Ubuntu
  quality jobs. Blocked until the Actions budget is raised (or the repository plan changes).
- Review: an independent reviewer reads the diff (not these notes) before the final push.
- Real hardware: idle fps, RSS, PowerShell spawn count on a low-end Windows laptop: `BLOCKED_EXTERNAL` (needs a device).
