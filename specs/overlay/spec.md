# Overlay window and chrome

**Area id**: `OVERLAY` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `src/main/index.ts` (window, hotkeys, tray, cursor watch), `src/main/island/`,
`src/main/features/overlay-state/`, `src/main/windows/`, `src/main/boot-tray.ts`,
`src/shared/overlay-chrome.ts`, `src/shared/overlay-placement.ts`, `src/shared/overlay-orb.ts`,
`src/shared/window-layering.ts`, `src/shared/ipc.ts` (`DEFAULT_SHORTCUTS`), `src/renderer/src/components/Bar.tsx`,
`ControlPill.tsx`, `OverlayPeek.tsx` · **UI rules**: `resources/metis/DESIGN.md` (Chrome, Island Y, Hover / leave,
After exclusive exit, Home), `docs/design/BAR-PILL.md`

## Purpose

The always-on-top Métis overlay: where it rests (Hide, Island or Bar), how it reveals and parks, its toolbar and orb,
how it is moved, summoned by hotkey or tray, and kept out of screen captures, on macOS and Windows.

## Who uses it

| Role | Can |
|---|---|
| Meeting attendee | Reveal and park the overlay, ask, start or stop Listen, move it, hide it from screen share |
| IT administrator | Lock overlay settings (layout, placement, content protection) through managed keys |

## Requirements

- **OVERLAY-FR-1**: The overlay MUST offer three chrome layouts, Hide, Island and Bar, chosen in Settings and applied
  at once without a reinstall. A fresh install MUST default to Hide.
- **OVERLAY-FR-2**: The overlay MUST offer two placements, top-center (default) and right-edge. Right-edge MUST NOT
  offer Bar (it resolves to Island), and a display under 432 px tall or 384 px wide MUST fall back to top-center.
- **OVERLAY-FR-3**: In Hide, the resting overlay MUST be invisible and click-through (a transparent hairline at the
  display's top edge).
- **OVERLAY-FR-4**: In Island, the resting overlay MUST be a small visible capsule at the top center of the display.
- **OVERLAY-FR-5**: In Hide and Island (top-center), resting the pointer in the top-center zone (±150 px
  around the bar centre, `TOP_CENTER_HOVER_HALF_WIDTH_PX`, never narrower than the physical notch and
  never wider than the work area) for about 250 ms MUST reveal the full Ask bar below the menu bar or
  notch. Menu-bar positions outside that zone, and points just below it (where meeting apps put mute /
  camera / share), MUST NOT reveal.
- **OVERLAY-FR-6**: A revealed Hide/Island overlay MUST stay open while the pointer is in the top-center zone or on the
  bar, and MUST park again within about 1–2 s after the pointer leaves both, without clearing the current answer.
- **OVERLAY-FR-7**: Closing Settings or leaving any other non-idle surface onto Hide or Island MUST park the overlay
  immediately, even if the pointer is still where the larger window was.
- **OVERLAY-FR-8**: In Bar, the bar MUST stay on screen and never auto-hide; its toolbar MUST carry a docked orb.
- **OVERLAY-FR-9**: Minimize-to-orb MUST exist only in Bar: clicking the docked orb collapses the overlay to that same
  41×41 circle, clicking the circle expands it, dragging it moves it. In Hide and Island the minimize control MUST be
  absent and any minimize request MUST be ignored without changing layout.
- **OVERLAY-FR-10**: The bar toolbar MUST show, left to right: the Métis mark (opens Settings), capture screen,
  Spotlight Ref, mode picker, deep thinking, screen-share visibility, Listen, then History (idle) or timer + pause +
  stop and Transcript (listening), the orb (Bar only) and the expand/collapse chevron. While listening it MUST NOT
  show "+ New meeting", and its controls MUST NOT overlap at the 880 px bar width.
- **OVERLAY-FR-11**: The orb MUST reflect app state: idle, listening, thinking, fact-check and connecting, with
  priority connecting > listening > fact-check > thinking > idle, and keep a constant circular size in every state.
- **OVERLAY-FR-12**: While Listen is active, the bar MUST show a recording indicator (a red recording dot on the
  Listen control and an elapsed timer); when paused, the dot MUST go grey and still.
- **OVERLAY-FR-13**: Every composited Métis window, the overlay included, MUST follow the "Hide from screen capture"
  setting (default on); the dictation HUD MUST always be hidden from capture.
- **OVERLAY-FR-14**: The toolbar's eye button MUST toggle that setting and state the current state and what a click
  will do ("Hidden from screen share. Click to make Métis visible." / "Visible in screen share. Click to hide
  Métis."); when the setting is managed it MUST be disabled and say so.
- **OVERLAY-FR-15**: The overlay MUST float above full-screen apps and stay on every workspace / Space.
- **OVERLAY-FR-16**: The app MUST register these default global shortcuts, rebindable in Settings except where
  noted: show/hide `CmdOrCtrl+\`, ask `CmdOrCtrl+Shift+Return` and `CmdOrCtrl+Shift+M`, new `CmdOrCtrl+Shift+R`,
  Listen `CmdOrCtrl+Shift+L`, capture `CmdOrCtrl+Shift+S`, fact-check `CmdOrCtrl+Shift+F`, Home
  `Control+Command+A` (macOS) / `Alt+Shift+H` (Windows), move `CmdOrCtrl+Alt+Arrows` (macOS) /
  `Alt+Shift+Arrows` (Windows). `CmdOrCtrl+Shift+M` opens Ask, has no Settings row, and a stored
  `metis-command` shortcut is ignored. Listen stays its own shortcut.
- **OVERLAY-FR-17**: A shortcut that is unsafe (a bare key, a navigation key, a lone modifier), a duplicate, or held
  by another app MUST NOT be registered, and MUST be reported to the user in the overlay and Settings.
- **OVERLAY-FR-18**: The show/hide shortcut MUST hide a visible overlay, and reveal a hidden or parked one with the
  ask input focused.
- **OVERLAY-FR-19**: The move shortcuts and dragging MUST move the overlay in Bar (60 px per press) and keep the
  place the user chose across collapse, expand and resize; top-center Hide/Island MUST NOT move; right-edge MUST
  move only vertically and remember the position per display.
- **OVERLAY-FR-20** (macOS): `Command+Control+Escape` MUST request a graceful quit of Métis and cannot be rebound.
- **OVERLAY-FR-21**: The tray / menu-bar item MUST offer Show / Hide, Settings, Start / Stop Listening (named for the
  action it performs now), Today's agenda, New, History, Copy diagnostics summary, Restart Métis window (disabled
  while capturing), Force Quit and Quit, with current shortcut labels. Clicking the item itself MUST open Settings.
- **OVERLAY-FR-22**: The overlay MUST open on the display under the pointer. After a display is removed, it MUST move
  to the top edge of the nearest remaining work area; after resume, unlock, a display change or a Spaces change it
  MUST restore its position, always-on-top and capture protection, but MUST NOT re-show a window the user hid or
  re-enable a protection the user turned off.
- **OVERLAY-FR-23**: The History shortcut and the tray History item MUST open History inside the overlay. They
  MUST NOT open a second window. History does not open before onboarding is done.
- **OVERLAY-FR-24** (Windows): Main MUST pass the device tier (`ultra-low-end`, `low-end`, `mid-range`, `high-end`) to
  the overlay renderer as `--metis-device-tier`, read as `window.metisPerf.deviceTier`. On other platforms it passes
  none. A window that does not get it (coach, permission helper, island, dictation HUD, any non-Windows window) MUST
  fall back to the `navigator` heuristic.
- **OVERLAY-FR-25**: On low-end (Windows) and ultra-low-end (all platforms) devices the decorative orb MUST rest at no
  more than 30 fps and run at no more than 60 fps while active; an unfocused orb rests at 15 fps when the tier is
  ultra-low-end or the `navigator` heuristic says ultra-low (the bridged tier never lifts that verdict). Mid-range and
  high-end cadence is unchanged, and the idle-orb kill switch still wins.
- **OVERLAY-FR-26**: The visual quality tier MUST be `low` on low-end (Windows) and ultra-low-end (all platforms)
  devices, whatever `navigator` reports.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| OVERLAY-AC-1 | A fresh profile | Overlay settings are read | Layout is Hide | test `resources/metis/src/shared/overlay-chrome.test.ts` |
| OVERLAY-AC-2 | Layout Hide or Island | The bar renders | No "Shrink Métis to a small globe" control; Bar shows it | test `resources/metis/src/renderer/src/components/Bar.test.tsx` |
| OVERLAY-AC-3 | Layout Hide or Island | Settings closes (surface becomes idle) | The overlay force-parks; Bar does not | test `resources/metis/src/shared/overlay-chrome.test.ts` |
| OVERLAY-AC-4 | Hide parked on a notched Mac | Pointer rests at the top center (camera / notch zone) | The Ask bar reveals | test `resources/metis/src/main/island/hover-hit-band.test.ts` |
| OVERLAY-AC-5 | Hide parked | Pointer at a left or right menu-bar item | Nothing reveals | test `resources/metis/src/main/island/hover-hit-band.test.ts` |
| OVERLAY-AC-6 | Ask bar revealed from Hide by hover | Pointer moves away from strip and bar | Main parks the overlay within 1–2 s | test `resources/metis/src/main/island/cursor-watch.test.ts` |
| OVERLAY-AC-7 | Hide revealed with an answer | Pointer leaves, then returns to the top edge | Same answer is still shown | by hand |
| OVERLAY-AC-8 | Bar, Listen active | Toolbar renders | Timer, Transcript and orb show; no "New meeting"; orb in listening state | test `resources/metis/src/renderer/src/components/Bar.test.tsx` |
| OVERLAY-AC-9 | Bar, listening, 880 px wide | Toolbar lays out | No two toolbar controls intersect | test `resources/metis/src/renderer/src/lib/bar-toolbar.layout.test.ts` |
| OVERLAY-AC-10 | Capture protection on or off | The eye button renders | Its label states the current state and the click result, never "Private view" | test `resources/metis/src/renderer/src/components/Bar.test.tsx` |
| OVERLAY-AC-11 | The native window matrix | Any composited window is listed | It follows the capture setting or is always protected | test `resources/metis/src/shared/window-layering.test.ts` |
| OVERLAY-AC-12 | Capture protection turned off by the user | Resume and unlock reconcile passes run | Protection is never turned back on | test `resources/metis/src/main/features/overlay-state/overlay-reconciler.test.ts` |
| OVERLAY-AC-13 | User hid the overlay | Screen unlocks | Overlay stays hidden; an OS-hidden one is re-shown | test `resources/metis/src/main/features/overlay-state/overlay-reconciler.test.ts` |
| OVERLAY-AC-14 | Overlay on a second display | That display is removed | Overlay moves to the top edge of the remaining work area | test `resources/metis/src/main/features/overlay-state/overlay-reconciler.test.ts` |
| OVERLAY-AC-15 | Settings holds a bare-key or navigation-key shortcut | Shortcuts register | It is refused and reported | test `resources/metis/src/shared/accelerator.test.ts` |
| OVERLAY-AC-16 | Listen is active | Tray menu is built | The item reads "Stop Listening" | test `resources/metis/src/main/boot-tray.test.ts` |
| OVERLAY-AC-17 | Overlay visible, layout Bar | User presses the show/hide shortcut twice | It hides, then reveals with the ask input focused | by hand |
| OVERLAY-AC-18 | Top-center Hide or Island | User presses a move shortcut | The overlay does not move | by hand |
| OVERLAY-AC-19 | Onboarding not done | History shortcut is pressed | History does not open | useGlobalHotkeys.test.ts |
| OVERLAY-AC-20 | The overlay window is created | Main builds its web preferences | `--metis-device-tier=<tier>` is passed, and an unknown tier value is ignored by the renderer | test `src/main/boot-window-rendering.test.ts`, `src/shared/perf-onboarding-compositor.test.ts` |
| OVERLAY-AC-21 | Low-end device, overlay idle | The orb redraws | At most 30 fps at rest and 60 fps while active; mid-range is unchanged | test `src/renderer/src/lib/decorative-frame-loop.test.ts` |
| OVERLAY-AC-22 | Ultra-low-end device, overlay unfocused | The orb rests | It redraws at 15 fps | test `src/renderer/src/lib/decorative-frame-loop.test.ts` |
| OVERLAY-AC-23 | Low-end or ultra-low-end device | The visual quality tier is resolved | It is `low` | test `src/renderer/src/lib/quality-tier.test.ts` |
| OVERLAY-AC-24 | No device tier is bridged to the window | The orb or quality tier is resolved | The `navigator` heuristic decides | test `src/renderer/src/lib/quality-tier.test.ts` |

## Out of scope

- Onboarding stage, its appearance picker and first park (ONBOARDING).
- Ask, capture, Listen and answer content (their own areas); this area owns only the controls that start them.
- Settings window contents beyond the overlay layout and capture-protection switches.

## Open questions

- The coach, permission helper, island and dictation HUD windows do not get the device tier yet, and `lazy-views`,
  `liquid-island-morph` and the jarvis-orb pixel ratio still read the `navigator` heuristic directly (OVERLAY-FR-24).

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Docs aligned with code; resolved doc gaps removed from open questions | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-12-16 | OVERLAY-FR-24..26: device tier reaches the renderer; orb cadence and `low` quality tier on low-end (Windows) and ultra-low-end (all platforms) | `004-low-end-windows-perf` |
