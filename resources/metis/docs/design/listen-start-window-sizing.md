# Listen Start Window Sizing

Status: Implemented

## Problem

Starting live transcription or opening the live transcript briefly showed the transparent overlay cut in half for roughly one second. Four separate timing and sizing behaviors stacked to produce that glitch:

1. **Stale shrink baseline across shared-root surface swaps.** `BarContainer` keeps one mounted root `<div ref={setRoot}>` across Settings, History, Review, Intelligence, and live Copilot. When leaving a tall surface such as Settings (`816px`) or History (`569px`) for the live Copilot bar (`~264px`), `useAutoResize` saw `264 < lastSentRef.current` and routed the transition into the two-stage streaming-markdown shrink debounce (`SHRINK_SETTLE_MS = 300ms` plus `SHRINK_HUG_MS = 200ms`). Every spinner or model-loading DOM mutation reset that timer, holding the stale height for ~1s.
2. **Main-process surface exit clamping to idle bar height.** Leaving Settings via `IPC.windowMode('surface')` called `leaveSettingsSurface()`, which clamped `lastBarHeight` to `BAR_IDLE_HEIGHT_PX`, and then `setWindowMode()` immediately resized the OS window down to idle bar height (`140px`), clipping the `~264px` Copilot UI in half until the renderer's next resize report arrived.
3. **Frame-1 expansion from idle Bar height.** Starting listening from an idle `~138px` Bar painted the `~264px` expanded Bar, Copilot body, and QuickActions row on Frame 1 while the Electron window was still `138px` tall until `ResizeObserver -> rAF -> IPC.windowResize` completed. Opening the transcript from a compact live bar had the same single-frame clip against the `~432px` expanded view.
4. **Late lazy-chunk resolution for Copilot.** `useLazyViewWarmup` waited `2000ms` on the fallback path before warming `answer` and `copilot`, and `.aw-body` had no local `Suspense` boundary, allowing a cold chunk to suspend above the Bar layout.

## Design and Invariants

- **Surface identity attribute on the auto-resize root.** `BarContainer` marks its root element with `data-surface-view="${view}:${panelOpen ? 'panel' : 'bar'}:${showListeningChrome ? 'listen' : 'idle'}:${transcriptShown ? 'tx' : 'notx'}"`. `useAutoResize` compares `data-surface-view` at the top of `measureAndPush` and resets `lastSentRef.current = 0` whenever the surface identity changes. Same-surface shrinks keep the two-stage debounce; cross-surface swaps commit on the first animation frame.
- **Minimum surface height on `IPC.windowMode('surface')`.** In `src/main/index.ts`, after `if (mode === 'surface') applyOverlayChrome({ type: 'surface-open' })` and before `setWindowMode()`, `lastBarHeight = Math.max(lastBarHeight, 288)` guarantees leaving Settings for an active surface never clamps the window to idle bar height.
- **Synchronous pre-growth on click.** `src/renderer/src/lib/listen-start-window.ts` exports `LISTEN_START_MIN_HEIGHT = 288`, `TRANSCRIPT_OPEN_MIN_HEIGHT = 432`, `prepareListenStartWindow`, and `prepareTranscriptOpenWindow`. Clicking Start listening or Transcript on a top-center, non-minimized Bar preloads the `copilot` chunk and synchronously calls `window.toto.resize(...)` before toggling React state when `window.innerHeight` is below the target floor (except when leaving `settings`, which is already tall).
- **Local `Suspense` isolation and eager Copilot warm-up.** `useLazyViewWarmup` uses a `120ms` fallback timeout for `answer` and `copilot` (leaving `VIEW_INTENT_TARGETS` untouched). Hovering or pressing the Start listening or Transcript controls in `Bar` preloads `copilot`. Both `Bar` and `RightEdgeSidecar` wrap their body slot in a local `Suspense` boundary with a `min-h-[56px]` status fallback so a cold lazy chunk never suspends past the bar chrome.
