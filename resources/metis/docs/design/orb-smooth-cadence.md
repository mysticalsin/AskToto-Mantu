# Smooth 60 fps Orb Cadence and Frame-Rate-Independent Physics

Status: Implemented

Related contracts: `DESIGN.md`, `docs/design/BAR-PILL.md`, `docs/design/ORB-SELECTION.md`.

## Problem

1. `REST_ORB_FPS_IDLE` in `src/renderer/src/lib/decorative-frame-loop.ts` capped visible resting orbs at 2 fps (one frame every 500 ms), turning the docked Bar Circle, Sparkle (Jarvis) orb, and Settings preview into a slideshow whenever the app was not actively listening or thinking. Because the overlay stays always-on-top while the user works in Teams, browsers, or slides, `document.hasFocus()` is usually false; dropping visible orbs below 60 fps made motion visibly stutter on both 60 Hz and 120 Hz ProMotion panels.
2. `src/renderer/src/lib/jarvis-orb.ts` stepped state lerps, velocity impulses, damping, particle integration, electron travel, and color lerps by fixed 1/60s constants without scaling by `dt`. Any frame-interval variation caused uneven particle velocity, and per-frame `new Color(...)` and connection-object array allocations created GC jitter in the WebGL loop.

## Design

### 1. Locked 60 fps visible cadence (macOS and Windows)

- `REST_ORB_FPS_ENGAGED = 60`, `REST_ORB_FPS_AMBIENT = 60`, `REST_ORB_FPS_IDLE = 60`, and `ORB_FPS_MAX = 60`.
- Both `orbFrameBudget({ resting, engaged })` and `jarvisLoopFps(state)` return `60` for every visible state (focused or unfocused, idle or active).
- On 60 Hz displays, `createFrameLoop` paints on every vsync with zero `setTimeout` timers.
- On 120 Hz ProMotion displays, `createFrameLoop` paints on every second vsync (60.0 fps) with zero `setTimeout` jitter because `frameWaitMs` stays below `MIN_TIMER_WAIT_MS` (17 ms).

### 2. Zero-allocation, `dt`-scaled WebGL physics in `jarvis-orb.ts`

- `jarvisFrameDt(clockAt, lastClockAt)` seeds the first frame (and reduced-motion one-shot frames) at `1/60s` (`JARVIS_DT_DEFAULT_S`) and clamps subsequent deltas to `[0.001, 0.05]` seconds so resuming after a hidden overlay never produces a particle spike.
- `step = rawDt * 60 * motionScale` normalizes all integration to a 60 Hz reference frame.
- Exponential smoothing uses `jarvisLerpAlpha(k, step) = 1 - (1 - k)^step` for state targets (`k = 0.02`) and color transitions (`k = 0.015`).
- Multiplicative damping uses `jarvisDampFactor(d, step) = d^step` for transition energy (`0.985`), cloud Z velocity (`0.94`), and particle velocity (`0.992`).
- Velocity impulses, radial pull, audio impulses, position integration, spin increments, and electron progression all scale by `step`.
- Color targets (`COLOR_IDLE`, `COLOR_THINKING`, `COLOR_SPEAKING`) are hoisted at module scope, and electron spawn reads directly from the preallocated `linePos` typed array (`connectionCount`) instead of building up to 500 transient objects per frame.

### 3. Hard 0 fps pause when not visible

Visible orbs never use a 0 fps budget, while non-visible orbs remain hard-stopped at 0 fps (0 rAF, 0 timers) via `createOrbLoopController` and `shouldRunOrbRaf`:

- Hide layout (8x2 park) and Island layout (132x15 peek): orb never mounts (`shouldRunOrbRaf === false`).
- Hidden or minimized overlay (`overlay:visibility` IPC signal from main, `overlayHidden() === true`).
- Hidden document (`document.visibilityState === 'hidden'`).
- Off-screen canvas (`IntersectionObserver` reporting `isIntersecting === false`).
- OS `prefers-reduced-motion: reduce`: paints one static frame and stops the loop.
- Unselected Settings orb picker card (`animate={false}`).
