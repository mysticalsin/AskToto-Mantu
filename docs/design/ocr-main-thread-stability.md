# Main-Thread OCR Stability and Background Screen Efficiency

Status: Implemented

## 1. Incident Forensics (`4a5fbd96...20004.sample` & `audit.log`)

Sampling of `Metis QA` (`pid 93274`, `bootId 4a5fbd96-9b57-45b6-9617-240623a5e8f4`) during the `20,004 ms` stall captured `385/386` main-thread frames inside:

- `ocr_core::__napi__ocr_read` (`ocr-core.darwin-arm64.node`)
- `_CFRunLoopRunSpecificWithOptions` -> `__CFRunLoopServiceMachPort` -> `mach_msg2_trap` on `DispatchQueue_1: com.apple.main-thread`

Memory remained bounded (`233.4 MB` physical footprint, `285.5 MB` peak), confirming a main-thread CFRunLoop deadlock rather than an OOM kill.

Four interacting causes triggered the hang:

1. **Synchronous N-API `ocr-core` on Electron Thread 0:** `src/main/features/screen-ocr/host.ts` enabled `ocr-core` inside `getMainOcrReader()`. `ocr-core` spins `_CFRunLoopRunSpecificWithOptions` synchronously on the calling thread, which re-enters AppKit's main event loop when invoked from Electron's main process.
2. **Redundant fallback on valid 0-line frames:** `readLinesWithFallback` checked `lines.some(...)` rather than `primary !== null`. Every wallpaper or blank frame that `utilityProcess` validly read as `{ lines: [] }` fell through to main-thread `ocr-core`.
3. **Background multi-display scan:** `captureScreenshotOnce` ran `selectReadableDisplayCapture` across all connected displays even on `bg-screen` and `prewarm` ticks, multiplying frame encoding and OCR work across 3 displays every 6 seconds and returning `displayMismatch: true` (preventing `screen-preprocess` from caching the empty result).
4. **Empty-screen rapid-cadence latch & missing luma print fallback:** `screen-preprocess.ts` updated `lastChangeAt = at` on repeated empty reads (holding the `1,000 ms` changing cadence instead of the `6,000 ms` idle cadence), and `preprocessDeps.fingerprint` lacked the `ocrCopies.printOf` / `mainFingerprintBase64` fallback when `utilityProcess` had no `nativeImage`.

## 2. Architecture & Invariants

1. **Async Out-of-Process Only on Main (`host.ts`):** Main-process OCR fallback never loads or invokes `ocr-core` (`loadOcrNative`). When `utilityProcess` (`ocr-frame-host.ts`) returns `null` or rejects, main falls back strictly to async child-process helpers (`metis-mac-helper ocr --serve` on macOS, `win-ocr` on Windows) with `0 ms` synchronous main-thread blocking.
2. **Trust Valid Empty Utility Reads (`host.ts`):** Any non-null `ScreenReading` with `width >= 1 && height >= 1` from `frames().readLines` (including `lines: []`) is authoritative and never triggers a second OCR pass in main.
3. **Interactive-Only Multi-Display Fallback (`screen-observation.ts` & `index.ts`):** `selectReadableDisplayCapture` runs only when `reason === 'ask' || reason === 'check'` (user-initiated capture or Settings self-check), never on `'background'` or `'prewarm'`.
4. **Calm Idle Cadence (`screen-preprocess.ts` & `host.ts`):** Repeated empty reads keep the idle `6,000-8,000 ms` cadence instead of resetting `lastChangeAt`, and `preprocessDeps.fingerprint` reuses `ocrCopies.printOf` and `mainFingerprintBase64` so perceptual deduplication works even when `utilityProcess` lacks `nativeImage`.
5. **The Reader Leaves for a Meeting on the Lowest Tier (`ocr-frame-parent.ts` & `screen-preprocess.ts`):** With speech decoded on a PC with 2 cores or 4 GB, `warmListenPath` calls `rest()` at Start. When a read is running, the helper goes one second after that read, which leaves room for its second pass. A look that is still taking its screenshot at Start asks the gate again before it reads, so it does not start a new helper. The helper and its Windows PowerShell hold about 250 MB. Without the two rules they stayed for the idle time of 120 seconds.
