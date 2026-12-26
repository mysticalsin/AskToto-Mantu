# Live Coach and Pre-Call Brief Visibility Parity and UX Upgrade

Status: Implemented

## Purpose

Ensure Live Coach (`CoachEdge`) and the 5-minute External Pre-Call Brief (`ExternalPreBriefPopup`) mirror Metis's visibility state in both dimensions, screen-share capture protection and desktop window hide/show, while upgrading both surfaces to match the elevated glass, typography, and token hierarchy defined in `DESIGN.md`.

## Visibility Parity Contract

1. **Screen-share capture protection (`contentProtection`):**
   - `src/main/ipc/coach-edge-ipc.ts` delegates `coachCpOn()` to `coachCaptureOn()` from `src/main/windows/coach-capture.ts` (`!devEnv('ASKTOTO_DISABLE_CP') && Boolean(getSettings().contentProtection)`).
   - When Metis is invisible to screen share (`contentProtection: true`), the Coach edge window calls `setContentProtection(true)`.
   - When Metis is visible to screen share (`contentProtection: false`), the Coach edge window calls `setContentProtection(false)` on creation and on every subsequent state publish, matching `syncCoachContentProtection()`.
   - `src/shared/window-layering.ts` records `coach` as `contentProtection: 'follows-setting'` with `appearsInCaptureWhenUnprotected: true`.
2. **Desktop window visibility (Hide/Show via hotkey, tray, or overlay park):**
   - `src/main/ipc/coach-edge-ipc.ts` exports `setCoachOverlayVisible(visible: boolean)` (initialized to `true` on `registerCoachEdgeIpc`).
   - When `visible` becomes `false`, any live visible `coachWin` is hidden immediately and `place()`, `scheduleFirstShow`, and `state`/`open` handlers refrain from calling `showInactive()` while hidden.
   - When `visible` becomes `true`, if `coachWin` already passed its first-show gate and is hidden, `coachWin.showInactive()` restores it without stealing focus.
   - `src/main/index.ts` wires `win.on('hide')` and `parkOverlayAfterHideSpring` to `setCoachOverlayVisible(false)`, and `win.on('show')`, `win.on('restore')`, `restoreBarWidth`, and `reveal` to `setCoachOverlayVisible(true)`.
   - `src/renderer/src/App.tsx` passes `stealth={hiddenFromScreenShare(settings?.contentProtection)}` and `overlayHidden={isExternalPreBriefOverlayHidden(...)}` into `ExternalPreBriefPopup`. When `overlayHidden` is `true`, `ExternalPreBriefPopup` renders `null`.

## UX and Visual Hierarchy (Tokens Only)

All styling consumes semantic CSS custom properties from `src/renderer/src/tokens.css` (zero hex literals; `scripts/check-color-literals.mjs` exits 0; zero em dashes in copy or docs).

- **Right-Edge Coach Surface (`CoachEdge.tsx`, `coach-edge.css`):**
  - Elevated glass card attached to the right display edge (`border: 1px solid var(--color-hair-strong)`, `border-radius: 16px 0 0 16px`, `--color-coach-surface-top` to `--color-coach-surface-bottom` gradient, `--shadow-panel`).
  - Top header bar with non-interactive visibility status pill (`EyeOff` "Private" when `view.contentProtection` is true, `Eye` "Visible" when false) and a compact pill `Fold` control (`data-coach-fold`, `aria-label="Fold"`).
  - Resting right-edge tab (`.coach-edge__pill`) preserves its `6px` resting width, expands cleanly to `10px` on hover/focus with accent highlight, and distinguishes listening (`--color-listen-live`) and unread cue (`--color-accent-2`) indicators.
  - Preserves `LiveCoachMount` lock copy (`LIVE_COACH_COPY.lock`) and keyboard focus order (keyboard open skips `data-coach-fold` and lands on the first coach control).
- **Coach Pre-Call Brief (`CoachBriefCard.tsx`):**
  - Scannable executive brief sub-cards (`rounded-[10px]`, `--color-hair-soft` border, `--color-chip-wash-quiet` fill), `11px` uppercase section headers (`--color-ink-3`), stakeholder chips for `people`, accented action rows for commitments (`youOwe`, `theyOwe`, `othersOwe`), and muted citation pills preserving exact `[source, date]` text.
- **In-Call Coach Panel (`LiveCoachPanel.tsx`, `LiveCoachMount.tsx`):**
  - Token-backed controls, structured `Next question` / `Then ask` callout container, tabular queue badge, and subtle divider above the privacy row.
- **5-Minute Floating External Pre-Call Brief (`ExternalPreBriefPopup.tsx`):**
  - Applies `.aw-hidden-rainbow` and a `"Private view"` pill badge when `stealth` is `true`, and a subtle `"Visible"` badge when `stealth` is `false`.
  - Upgraded header metadata strip, attendee role pills, open-deal stage chips, follow-up checklist rows with `--color-warn` accent rule, and separated action bar (`Dismiss` and `Open Coach`).
