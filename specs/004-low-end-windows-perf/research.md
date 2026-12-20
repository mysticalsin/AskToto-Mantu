# Research: low-end Windows performance and transcript quality

Audit of GitHub `main` 10050a057 (v2.21.3), 2026-12-16. Read-only: no repository code was run (D-28). Labels:
`OBSERVED` (read in code), `DERIVED` (reasoned from code), `ASSUMED` (needs hardware or Chromium behaviour to confirm).
No meeting content was read or copied.

## R1. Device tiering exists but stops at ultra-low-end

- `OBSERVED` `src/shared/device-budget.ts:48-86` tiers: ultra-low-end (cores <= 2 or RAM <= 4 GB), low-end (cores <= 4
  or RAM <= 8 GB), high-end (>= 10 cores and >= 24 GB), mid-range otherwise.
- `OBSERVED` `device-budget.ts:160-180`: the low-end profile sets every Chromium cap to `null`.
- `OBSERVED` `src/main/low-spec-switches.ts:19`: `if (!hw.ultraLowSpec) return`, so low-end gets no switch at all.
- `OBSERVED` the tier is never sent to the renderer; `src/renderer/src/lib/decorative-frame-loop.ts:34-50` has its own
  `navigator` check for ultra-low only. `ASSUMED` Chromium rounds `navigator.deviceMemory` and caps it at 8.
- Decision: keep thresholds, widen what low-end does (FR-001..FR-005), send the tier through the existing
  `window.metisPerf` preload object (`src/preload/index.ts:803`) via a `--metis-device-tier=` argument.

## R2. Overlay cost

- `OBSERVED` `decorative-frame-loop.ts:19-24`: idle, ambient and engaged orb cadence 120 fps on every non-ultra-low
  machine. The overlay is always visible and always on top.
- `OBSERVED` `src/renderer/src/lib/jarvis-orb.ts`: default orb is a Three.js WebGL renderer with antialias and
  supersampling; only the glass orb (`glass-orb-shader.ts:198-208`) uses `failIfMajorPerformanceCaveat` with a 2D
  fallback. Not in this feature's first slice (needs a per-orb fallback design); tracked in plan.
- `OBSERVED` `src/main/index.ts:1187` `disable-renderer-backgrounding` on every machine (kept: transcription worker
  depends on it).

## R3. Background screen OCR on Windows

- `OBSERVED` `src/main/features/screen-ocr/reader-gates.ts:46-62`: battery-saver = thermal state serious/critical or
  `isLowPowerModeEnabled()`. `DERIVED` both are macOS-only in Electron, so on Windows the gate is always false.
- `OBSERVED` `powerMonitor.isOnBatteryPower()` is already used in `careful-pass-power.ts`.
- `OBSERVED` OCR helper stays up 120 s after its last frame regardless of tier (`ocr-frame-parent.ts`).

## R4. Transcript pipeline

- `OBSERVED` capture: mic and loopback in separate AudioContexts and worklets, never mixed
  (`listen-audio-channels.ts`). Context requested at 16 kHz; on refusal it runs at the device rate and the worklet
  resamples (`listen-audio-channels.ts:125-130`).
- `OBSERVED` `src/renderer/src/lib/pcm-format.ts:12-62`: resampler is a box filter. `DERIVED` downsampling 48 to 16 kHz:
  first sidelobe about -13 dB (aliasing), about -3 dB droop at 7 kHz; upsampling 8 to 16 kHz holds each sample
  (imaging above 4 kHz). Shared by four worklets (`whisper-worklet-src.ts`, `cloud-capture-worklet-src.ts`,
  `command-speech-worklet-src.ts`, `dictation-hud/worklet-src.ts`) through `PCM_16K_RESAMPLER_SRC`.
- `OBSERVED` `pcm-format.test.ts` pins box-filter output values (hold upsampling, averaged 48 kHz values, exact DC).
- `OBSERVED` `whisper-worklet-src.ts:88` and `listen-audio-channels.ts:100-106`: Float32 to Int16 by `* 32767` into an
  `Int16Array` (truncation).
- `OBSERVED` `whisper-worklet-src.ts:114-123,232`: every turn is decoded twice (partial at 640 ms, then final).
  `src/renderer/src/lib/listen-decode-pump.ts:67,604-614`: queue capped at 32 windows, oldest dropped.
- `OBSERVED` `src/shared/transcript-filter.ts:13`: whole-line "okay", "ok", "thanks", "thank you", "bye", "you" are
  dropped as hallucinations at four call sites, without an audio-level check. Out of scope (spec open question).
- `OBSERVED` `src/shared/asr-hardware-preference.ts:56-58` returns Parakeet at every RAM size; LISTEN-FR-11 says
  Whisper above 8 GB. Spec drift, open question.

## R5. Native code (Rust, Go)

- `OBSERVED` `ocr-core.node` (Rust, napi) is built for win32-x64 in `release.yml` and `ocr-core.yml`, packaged as
  `extraResources` (`electron-builder.yml:141-145`), loaded by `src/main/native-accel.ts:58-88` with a null fallback.
- `OBSERVED` `native/ontology-engine` and `native/okf-organizer`: no workflow, no `package.json` script builds them;
  `electron-builder.yml:284-286,401-403` packages `resources/ontology-engine` if present. `DERIVED` shipped builds run
  the JS fallback (`ontology-fallback-helpers.ts`).
- `OBSERVED` `analyzePcm16Native` / `pcm16ToFloat32Native` (`native-accel.ts:138-149`) have no production caller.
- `OBSERVED` ontology engine child (`src/main/brain/ontology-engine.ts:284`) has no idle stop.
- `OBSERVED` no Go in the repository. `DERIVED` ASR, OCR, speaker embedding already run in utility processes and a
  worker thread; no concurrent I/O daemon was found whose cost a Go sidecar would cut. Cost of Go: a third toolchain
  on mac and Windows CI, Authenticode signing and notarization of another binary, 10-20 MB RAM per process.
- `DERIVED` Rust in AudioWorklets is not possible through N-API (worklets cannot load native modules); a Rust-to-WASM
  resampler would add a build step for a loop that costs about 1% of one core in JS.

## R6. Verification constraints

- `OBSERVED` AGENTS.md D-28: tests run only in GitHub Actions; `npx tsc --noEmit -p <tsconfig>` is allowed locally.
- `OBSERVED` 2026-12-16: every job of the last five `main` runs was never started ("Actions budget is preventing
  further use"). CI evidence for this feature waits on the budget or on the repository becoming public.
- `OBSERVED` local baseline typecheck on `main`: no type errors (one sandbox write error on `.tsbuildinfo`).
