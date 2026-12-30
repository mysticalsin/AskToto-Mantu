# Liquid-Morph Dynamic Island Pill (`overlayLayout: 'island'`)

Status: Active

Design note extending [DESIGN.md](../../DESIGN.md) for the **Pill / Island** rest option (`overlayLayout === 'island'`).

## Scope
- **In scope:** The always-visible top-center Island / Pill rest surface (`OverlayPeek` when `rest === 'island'`).
- **Out of scope (frozen):**
  - `hide` ("Hidden") remains the invisible `8x2` click-through hairline (`OVERLAY_HIDE_PARK`).
  - `bar` ("Full bar") remains the `880x84` full bar + `41x41` `thinking-orbs` ControlPill.

## Geometry & Window Discipline
- **Pill canvas size:** `OVERLAY_ISLAND_PEEK = { width: 216, height: 34 }` (`226x38` with `OVERLAY_PEEK_WIDTH_PAD = 10`, `OVERLAY_PEEK_HEIGHT_PAD = 4`).
- **Top-edge clearance:** Total window height (`38px`) stays strictly below `TEAMS_UNDER_ISLAND_Y = 40` and `BAR_MIN_HEIGHT = 44`, and width (`226px`) stays within `HOVER_ISLAND_WIDTH_MAX_PX = 250`.
- **Transparent overlay:** Pixels outside the liquid capsule, satellite circle, and soft outer rim glow render with `alpha = 0` so the floating liquid island sits directly over the desktop without an opaque rectangular box.

## Visual Language (Métis Brand DNA)
Adapted from Dinggao Component 06 (MIT, license shipped at `src/renderer/src/lib/DINGGAO-LICENSE.txt`):
- **Liquid body (WebGL2 polynomial smooth-min `smin` metaball shader + Canvas 2D fallback):**
  - Deep Mantu obsidian-violet glass (`rgb(20, 7, 36)` core to `rgb(34, 14, 62)` rim) with upper glass curvature sheen.
  - Crisp 1px Fresnel specular border in Mantu lavender (`rgb(179, 136, 240)`).
  - Contained outer ambient glow in Mantu Bright Purple (`rgb(127, 0, 218)` / `rgb(166, 77, 255)`), adding a subtle lavender-cyan aurora ring when stealth (`contentProtection`) is enabled.
- **Live Métis HUD overlay (Canvas 2D):**
  - Left pulsing status dot + tracked monospace label reflecting real `PeekView` state:
    - Idle: Mantu purple (`#a64dff`) + `MÉTIS`
    - Listening / Dictating: live cyan (`#43d5dc`) + `LIVE`
    - Speaking: live cyan (`#43d5dc`) + `TALK`
    - Working / Thinking: bright lavender (`#b388f0`) + `THINK`
    - Degraded / Confirming: warning amber (`#fac775`) + `MIC` / `WAIT`
    - Upcoming calendar meeting: lavender + countdown label (`NEXT` or `view.label`). A cancelled or declined event is
      never counted down to.
    - Quiet mode: muted lavender + `QUIET`
  - Right 7-bar symmetrical harmonic equalizer in Mantu lavender-to-purple gradient (shifting to luminous cyan-to-lavender during active `LIVE` audio), calm low breathing at idle and lively harmonic response when active.
  - Right liquid-morph satellite circle detaching and re-fusing smoothly with a surface-tension liquid neck on an 8-second loop, revealing a glowing Métis concentric orbital emblem (or pending confirmation count badge).

## Performance, Motion & Accessibility
- Pauses `requestAnimationFrame` at `0 fps` whenever `document.visibilityState === 'hidden'`, `overlayHidden()` is true, or `prefers-reduced-motion: reduce` is enabled (rendering one static high-DPI frame).
- Zero hex literals in `.tsx` or non-token `.css` files (`scripts/check-color-literals.mjs` clean).
- Preserves the single interactive reveal button (`aria-label`, hover/click/focus `onReveal`, `data-hug-width`) and screen-reader status semantics (`PeekContent`).
