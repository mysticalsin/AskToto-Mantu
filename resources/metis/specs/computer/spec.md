# Computer

**Area id**: `COMPUTER` · **Status**: Draft · **Last updated**: 2026-11-28
**Code** (under `resources/metis/`): `src/main/computer-control/`, `src/main/command-control.ts`,
`src/main/metis-command-*.ts`, `src/shared/metis-command-contract.ts`, `src/main/task-browser/`, `src/main/tasks/`,
`src/main/features/{routines,assistants,screen-observation,screen-ocr,screen-marks}/`,
`src/main/ipc/{command-confirm,task-card,task-browser,routines,assistants}-ipc.ts`; renderer `CommandProposalCard.tsx`,
`CommandProposalHost.tsx`, `src/renderer/src/annotation/`, `features/routines/RoutinesSection.tsx`,
`features/settings/TaskBrowserSection.tsx` · **UI rules**: `resources/metis/DESIGN.md` (Transient pointers, Copy)

## Purpose

Let Métis look at the screen when asked and act on the user's computer only with their explicit, per-action approval:
voice/typed commands, desktop tasks, a sandboxed task browser, routines, assistants and on-screen pointers.

## Who uses it

| Role | Can |
|---|---|
| Signed-in user | Approve or cancel a command card, stop/dismiss task cards, release control with Escape, manage routines and assistants, clear the task-browser profile |
| macOS user | Additionally: let Métis drive another app's controls through the Accessibility helper, screen OCR |

## Requirements

**Command proposals**

- **COMPUTER-FR-1**: One command utterance MUST produce at most one proposal (never a guessed chain); meeting input never
  produces one, and nothing runs until the user confirms the card.
- **COMPUTER-FR-2**: The card MUST show a main-built title, the user's exact argument quoted and/or a fixed detail
  sentence, and a verb button plus Cancel (never "OK"/"Confirm"); it never shows transcript text, the nonce or the hash.
- **COMPUTER-FR-3**: The card MUST expire after 12 s (30 s with assistive technology on); expiry cancels, never confirms.
  Return confirms and Escape cancels, but a held, repeated or under-300 ms Return is ignored.
- **COMPUTER-FR-4**: A confirmation MUST be bound to the proposal id, nonce and the hash of the exact request, be usable
  once, come from the owning window, and re-check policy; an expired, replaced or cancelled proposal does nothing.
- **COMPUTER-FR-5**: When a command cannot start (signed out, meeting recording, app missing, Automation or
  Accessibility not allowed) the user MUST get an honest sentence instead of a card, with "Open System Settings" for
  missing permissions; Cancel says "Cancelled. Nothing was done."
- **COMPUTER-FR-6**: An action whose effect cannot be verified MUST be reported as unverified, never as done, and MUST
  NOT be retried automatically.

**Desktop tasks**

- **COMPUTER-FR-7**: Each confirmed action MUST run as a task card (queued, running, stopping, done, not done,
  uncertain) visible only to its own window; queued/running cards can be stopped, not-done/uncertain cards dismissed.
- **COMPUTER-FR-8**: Tasks MUST run one desktop effect per owner at a time in arrival order, never two on the same app at
  once, and drop a job that waited past its queue deadline; Stop cancels queued work unrun and aborts running work.
- **COMPUTER-FR-9**: Before Métis takes foreground control it MUST ask a separate question (a grant does not skip it by
  default) and arm Escape; if Escape cannot be armed, control is not taken. Escape MUST stop the step at once and return
  focus to the previous app within 300 ms.
- **COMPUTER-FR-10**: Task state MUST be kept in an encrypted archive; after a restart an interrupted dispatch shows once
  as uncertain and is never replayed, planning and quota-paused tasks are cancelled, and an unreadable archive is set
  aside, not overwritten.

**Computer control (Accessibility helper)**

- **COMPUTER-FR-11** (macOS): Métis MUST drive another app's controls only through a plan the user confirmed on the
  confirm card (app, every step, and whether a destructive control may be pressed); on Windows computer control is
  unavailable (`unsupported_platform`).
- **COMPUTER-FR-12** (macOS): It MUST refuse while a meeting records, and never drive Métis itself, terminals,
  credential/password apps or secure fields.
- **COMPUTER-FR-13** (macOS): A plan MUST stop, with a plain sentence, at more than 12 steps, after 60 s, on no or several
  matching controls, or when the screen does not show the expected result; nothing is guessed.
- **COMPUTER-FR-14** (macOS): A content-free receipt MUST be written before every act; an uncertain act may be replayed at
  most once and only when the screen proves it did not happen; a press or select is never replayed.

**Task browser**

- **COMPUTER-FR-15**: Task web pages MUST open only in a Métis-owned, sandboxed window with no preload, https only, all
  permissions denied, downloads cancelled, one window per task (capped), new windows kept in the same window or refused;
  the user's own browser is never driven.
- **COMPUTER-FR-16**: The first task window MUST wait for the one-time profile disclosure; Settings MUST be able to clear
  the task profile and report a failure.

**Routines and assistants**

- **COMPUTER-FR-17**: A routine MUST be created only after a preview (next three runs, "Runs while Métis is open") and the
  user's consent echoing its hash; it runs only while Métis is open, on wall-clock time in its zone across DST.
- **COMPUTER-FR-18**: Missed runs MUST coalesce into one; resume never replays them; network or quiet hours wait rather
  than fail; three real failures pause the routine; a scheduled task only proposes an action, never executes it; tools
  are read-only (`connector.read`, `web.search`).
- **COMPUTER-FR-19**: An assistant MUST be created only from the owner's own command and an exact-preview confirm within
  10 minutes (up to 5 per confirm, 100 per owner); built-in system assistants are read-only, and assistants are visible
  only to their owner.

**Screen observation, OCR, marks**

- **COMPUTER-FR-20**: The screen MUST be captured only for an Ask/explicit capture, an opted-in hover prewarm, the Settings
  self-check, or the opted-in background reader. That reader is the only timer. With an on-device OCR engine it samples
  on the short OCR watch (`OCR_WATCH_INTERVAL_MS`, 1s); otherwise it keeps its slower describe interval.
- **COMPUTER-FR-21**: Lock, sleep, Private View, losing Screen Recording permission or removing a display MUST drop pending
  captures, and a frame from before that MUST NOT be sent.
- **COMPUTER-FR-22**: Screen text recognition MUST stay on the on-device engine already selected for the platform: macOS
  Vision via the helper, Windows OCR via the bundled helper. No other platform has a reader. A missing reader is
  "no OCR", never empty text, and never a cloud vision call. A screen question uses that text. The frame is not sent
  to Dust, a cloud vision model, or an LLM to be read. When the reader is missing, the ask box says the screen reader
  is not on this computer.
- **COMPUTER-FR-25**: Settings → Speech "Preload screen context" MUST show off when the screen reader is missing, with the sentence "This stays off. The screen reader is not on this computer." The saved choice MUST be left as it is. "Managed by your organization" MUST show only when `backgroundScreenContext` is managed.
- **COMPUTER-FR-24**: While the opted-in background reader is running and an on-device OCR engine is present, it MUST
  sample through the existing screen-observation capture (no second capture stack). An unchanged frame MUST NOT be read
  again. Private View, or the existing screen-permission gate when it is closed, MUST skip the sample. A failed capture
  or read MUST yield nothing and MUST NOT throw, and MUST NOT send the frame or the OCR text to a cloud vision model.
- **COMPUTER-FR-23**: A screen mark MUST be placed only on the live Ask screenshot, be removed when a newer screenshot
  is taken, and all marks cleared on Stop, lock, sign-out, Private View or permission loss; marks are drawn in a
  click-through, non-focusing, capture-hidden window per display, with a step number and no text.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| COMPUTER-AC-1 | A chained utterance | Command runtime parses it | No proposal is made | test `resources/metis/src/main/metis-command-runtime.test.ts` |
| COMPUTER-AC-2 | A proposal card | It is rendered | Verb + Cancel buttons, argument quoted, never styled destructive, no nonce or hash | test `resources/metis/src/renderer/src/components/CommandProposalCard.test.tsx` |
| COMPUTER-AC-3 | A live proposal | Its TTL passes | It expires and cannot be confirmed | test `resources/metis/src/main/command-control.test.ts` |
| COMPUTER-AC-4 | A proposal | Another window confirms it | Rejected, nothing executes | test `resources/metis/src/main/command-control.test.ts` |
| COMPUTER-AC-5 | A dispatch that throws | It settles | Recorded uncertain, reported unknown, never retried | test `resources/metis/src/main/tasks/desktop-action-task-bridge.test.ts` |
| COMPUTER-AC-6 | A queued task card | User stops it | It becomes not done and never executes | test `resources/metis/src/main/tasks/desktop-action-task-bridge.task-cards.test.ts` |
| COMPUTER-AC-7 | Two owners' tasks | Both target the same app | They never run at once; different apps overlap | test `resources/metis/src/main/tasks/desktop-action-task-bridge.test.ts` |
| COMPUTER-AC-8 | Escape cannot be armed | A step needs foreground control | Control is refused | test `resources/metis/src/main/tasks/focus-request.test.ts` |
| COMPUTER-AC-9 | Métis holds control | User presses Escape | Step stops at once, focus returns within 300 ms | test `resources/metis/src/main/tasks/escape-release.test.ts` |
| COMPUTER-AC-10 | Interrupted dispatch in archive | App restarts | Shown as uncertain, not replayed | test `resources/metis/src/main/tasks/desktop-action-task-bridge.test.ts` |
| COMPUTER-AC-11 | Windows host | Computer control is asked | Unavailable, nothing spawned | by hand |
| COMPUTER-AC-12 | Task browser | A non-https address is requested | No window is created | test `resources/metis/src/main/task-browser/task-browser.test.ts` |
| COMPUTER-AC-13 | Disclosure not acknowledged | First task window requested | Refused until acknowledged | test `resources/metis/src/main/task-browser/task-browser.test.ts` |
| COMPUTER-AC-14 | Routine with five missed runs | Engine ticks | One run claimed, one coalesced(4) | test `resources/metis/src/main/features/routines/routine-engine.test.ts` |
| COMPUTER-AC-15 | Daily 09:00 routine | DST changes | Still runs at 09:00 local | test `resources/metis/src/main/features/routines/schedule.test.ts` |
| COMPUTER-AC-16 | Assistant proposal | It is not confirmed within the TTL | Nothing is created | test `resources/metis/src/main/features/assistants/assistant-service.test.ts` |
| COMPUTER-AC-17 | Background reader off | A background capture is requested | Refused, no frame | test `resources/metis/src/main/features/screen-observation/screen-observation.test.ts` |
| COMPUTER-AC-18 | A captured frame | A revocation (e.g. lock) happens before send | Frame is refused | test `resources/metis/src/main/features/screen-observation/screen-observation.test.ts` |
| COMPUTER-AC-19 | Windows host | OCR is requested | The Windows reader is selected; the macOS extract is never called | test `resources/metis/src/main/features/screen-ocr/engine.win32.test.ts` |
| COMPUTER-AC-21 | On-device OCR, Private View off, screen access on | The watch samples the same frame twice | The second sample captures but does not read | test `resources/metis/src/main/features/screen-ocr/ocr-watch.test.ts` |
| COMPUTER-AC-22 | Private View on, or screen access off | A sample is due | No capture and no read | test `resources/metis/src/main/features/screen-ocr/ocr-watch.test.ts` |
| COMPUTER-AC-23 | The capture or the on-device read throws | The watch samples | It resolves with nothing read and does not throw | test `resources/metis/src/main/features/screen-ocr/ocr-watch.test.ts` |
| COMPUTER-AC-20 | Marks on a screenshot | A newer screenshot is noted | Older marks are deleted, not re-projected | test `resources/metis/src/main/features/screen-marks/screen-marks.test.ts` |
| COMPUTER-AC-24 | Screen reader missing, preload saved on | The Speech switch is derived | It shows off, does not save, and shows the managed chip only when `backgroundScreenContext` is managed | test `resources/metis/src/renderer/src/features/settings/AudioTab.audio-choice.test.ts` |

## Out of scope

- Connector and Microsoft 365 writes and their confirm cards (connectors area), beyond reusing the card here.
- Dictation and speech capture for commands (LISTEN).
- Screen capture for Ask prompts and Private View itself (OVERLAY).

## Open questions

- **Decided 2026-11-12**: computer-plan execution and task-browser windows are **not shipped** (dormant, no production caller); their requirements describe the built-but-unwired behaviour.
- Screen marks are placed only through the QA-only IPC today (walkthrough and voice placement not wired). Ship date?
  `[NEEDS CLARIFICATION]`
- **Decided 2026-11-12**: the 12-step / 60 s action cap and the routine bounds are final; the PROPOSED tags in code go.

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-11-27 | On-device OCR watch: 1s sample on the existing capture, skip unchanged frames, Private View and the screen gate still block it, failures yield nothing. No cloud vision reader. | — |
| 2026-11-27 | A screen question is grounded in that OCR text. A missing reader is named in the ask box. The frame is not sent to a model to be read. | — |
| 2026-11-28 | Preload screen context stays off when the reader is missing, and that lock is not an organisation chip (COMPUTER-FR-25, COMPUTER-AC-24) | — |
