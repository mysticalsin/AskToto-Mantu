# Overlay window and chrome

**Area id**: `OVERLAY` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `src/main/index.ts` (window, hotkeys, tray, cursor watch), `src/main/island/`,
`src/main/features/overlay-state/`, `src/main/features/home/`, `src/main/windows/`, `src/main/boot-tray.ts`,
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
  setting (default on); the screen-mark annotation window MUST always be hidden from capture.
- **OVERLAY-FR-14**: The toolbar's eye button MUST toggle that setting and state the current state and what a click
  will do ("Hidden from screen share. Click to make Métis visible." / "Visible in screen share. Click to hide
  Métis."); when the setting is managed it MUST be disabled and say so.
- **OVERLAY-FR-15**: The overlay MUST float above full-screen apps and stay on every workspace / Space.
- **OVERLAY-FR-16**: The app MUST register these default global shortcuts, rebindable in Settings: show/hide
  `CmdOrCtrl+\`, ask `CmdOrCtrl+Shift+Return`, new `CmdOrCtrl+Shift+R`, Listen `CmdOrCtrl+Shift+L`, command
  `CmdOrCtrl+Shift+M`, capture `CmdOrCtrl+Shift+S`, fact-check `CmdOrCtrl+Shift+F`, Home `Control+Command+A`
  (macOS) / `Alt+Shift+H` (Windows), move `CmdOrCtrl+Alt+Arrows` (macOS) / `Alt+Shift+Arrows` (Windows and Linux,
  where Ctrl+Alt+Arrow is already reserved).
- **OVERLAY-FR-17**: A shortcut that is unsafe (a bare key, a navigation key, a lone modifier), a duplicate, or held
  by another app MUST NOT be registered, and MUST be reported to the user in the overlay and Settings.
- **OVERLAY-FR-18**: The show/hide shortcut MUST hide a visible overlay, and reveal a hidden or parked one with the
  ask input focused.
- **OVERLAY-FR-19**: The move shortcuts and dragging MUST move the overlay in Bar (60 px per press) and keep the
  place the user chose across collapse, expand and resize; top-center Hide/Island MUST NOT move; right-edge MUST
  move only vertically and remember the position per display.
- **OVERLAY-FR-20** (macOS): `Command+Control+Escape` MUST request a graceful quit of Métis and cannot be rebound.
- **OVERLAY-FR-21**: The tray / menu-bar item MUST offer Show / Hide, Settings, Start / Stop Listening (named for the
  action it performs now), Today's agenda, New, Open Home, Copy diagnostics summary, Restart Métis window (disabled
  while capturing), Force Quit and Quit, with current shortcut labels. Clicking the item itself MUST open Settings.
- **OVERLAY-FR-22**: The overlay MUST open on the display under the pointer. After a display is removed, it MUST move
  to the top edge of the nearest remaining work area; after resume, unlock, a display change or a Spaces change it
  MUST restore its position, always-on-top and capture protection, but MUST NOT re-show a window the user hid or
  re-enable a protection the user turned off.
- **OVERLAY-FR-23**: Home MUST be one ordinary (not always-on-top) window opened from the Home shortcut or the tray;
  every entry point opens or focuses the same window, it opens on the pointer's display and it does not open before
  onboarding is done.
- **OVERLAY-FR-24**: Opening the right-edge dock MUST slide its drawer in from the right on transform only, from
  `translate3d(18px, 0, 0)` to `translate3d(0, 0, 0)` over 320ms. Reduced motion MUST skip that transition. The dock
  remains the Ask, Capture, and transcript panel.
- **OVERLAY-FR-26**: The live coach card sits on the right side, lower, and MUST appear only when a cue is visible or the consent question is asking. It MUST show at most one recommendation. When the engine has a cue, the card MUST label it ACT NOW, CONSIDER, or REMEMBER by the cue kind already stored (no new model call), then the recommendation, why it appeared, and the suggested question if one exists. Skip MUST dismiss it. The card MUST NOT take focus on its own. With no cue, the coach card MUST NOT be shown. Absent Spotlight or news MUST omit that block and MUST NOT invent a case study. The saved Live coach switch MUST stay off.
- **OVERLAY-FR-25**: The pre-meeting recap is its own card stuck to the top right. The live coach is its own card stuck lower on the right. Neither is a chip beside the top bar, and neither is a full-height empty column. Each card MUST enter on transform only, from `translate3d(100%, 0, 0)` to rest, in 180 ms, with no scale and no bounce. It MUST NOT take focus. Reduced motion MUST fade it and MUST NOT slide it. The top bar stays top center. Overlay placement is not set to the right edge.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| OVERLAY-AC-1 | A fresh profile | Overlay settings are read | Layout is Hide | test `resources/metis/src/shared/overlay-chrome.test.ts` |
| OVERLAY-AC-2 | Layout Hide or Island | The bar renders | No "Minimize to the orb" control; Bar shows it | test `resources/metis/src/renderer/src/components/Bar.test.tsx` |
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
| OVERLAY-AC-19 | Onboarding not done | Home shortcut is pressed | Home does not open | test `resources/metis/src/main/features/home/home-runtime.test.ts` |
| OVERLAY-AC-20 | Linux | Default move shortcuts are read | They are Alt+Shift+Arrows, not Ctrl+Alt+Arrows | test `resources/metis/src/shared/ipc.test.ts` |
| OVERLAY-AC-21 | No cue, and a cue | The right-edge window renders | No quiet card. The recap slot is at the top. The coach slot is lower and only with a cue. Entry is translate from the right, 180 ms, no bounce. Reduced motion fades. Nothing takes focus | test `resources/metis/src/renderer/src/components/live-coach/CoachQuietSlide.test.tsx` |
| OVERLAY-AC-22 | Right-edge dock stylesheet | The open drawer rule is read | Transform moves from 18px right to 0 in 320ms; reduced motion skips it | test `resources/metis/src/renderer/src/components/RightEdgeSidecar.slide.test.ts` |
| OVERLAY-AC-23 | A stored cue, or none | The coach card renders | One recommendation uses ACT NOW, CONSIDER, or REMEMBER from its kind, plus why and the question if any. The edge window does not show that card until a cue is visible. No invented Spotlight or news | test `resources/metis/src/renderer/src/coach/CoachEdge.test.tsx` |

## Out of scope

- Onboarding stage, its appearance picker and first park (ONBOARDING).
- Ask, capture, Listen and answer content (their own areas); this area owns only the controls that start them.
- Settings window contents beyond the overlay layout and capture-protection switches.

## Open questions


## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Docs aligned with code; resolved doc gaps removed from open questions | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-11-27 | Linux move defaults avoid the reserved Ctrl+Alt+Arrow workspace chords (OVERLAY-AC-20) | — |
| 2026-11-27 | Quiet coach sentence stays on the right edge while the switch stays off (OVERLAY-FR-25) | — |
| 2026-11-27 | Right-edge drawer slide restored (OVERLAY-FR-24, OVERLAY-AC-22) | — |
| 2026-11-27 | Coach card shows one stored cue, or the quiet sentence (OVERLAY-FR-26, OVERLAY-AC-23) | — |
| 2026-11-27 | Recap card at the top right, coach card lower on the right only when a cue shows (OVERLAY-FR-25, OVERLAY-FR-26) | — |
