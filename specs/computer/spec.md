# Computer

**Area id**: `COMPUTER` · **Status**: Draft · **Last updated**: 2026-11-28
**Code** (under `resources/metis/`): `src/main/command-control.ts`,
`src/main/metis-command-*.ts`, `src/shared/metis-command-contract.ts`, `src/main/tasks/`,
`src/main/features/{assistants,screen-observation,screen-ocr}/`,
`src/main/ipc/{command-confirm,task-card,assistants}-ipc.ts`; renderer `CommandProposalCard.tsx`,
`CommandProposalHost.tsx` · **UI rules**: `resources/metis/DESIGN.md` (Transient pointers, Copy)

## Purpose

Let Métis look at the screen when asked and act on the user's computer only with their explicit, per-action approval:
voice and typed commands, desktop tasks and assistants.

## Who uses it

| Role | Can |
|---|---|
| Signed-in user | Approve or cancel a command card, stop task cards, release with Escape, manage assistants |
| macOS user | Additionally: screen OCR |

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

**Assistants**

- **COMPUTER-FR-19**: An assistant MUST be created only from the owner's own command and an exact-preview confirm within
  10 minutes (up to 5 per confirm, 100 per owner); built-in system assistants are read-only, and assistants are visible
  only to their owner.

**Screen observation and OCR**

- **COMPUTER-FR-20**: The screen MUST be captured only for an Ask/explicit capture, an opted-in hover prewarm, the Settings
  self-check, or the opted-in background reader; nothing is captured on a timer.
- **COMPUTER-FR-21**: Lock, sleep, Private View, losing Screen Recording permission or removing a display MUST drop pending
  captures, and a frame from before that MUST NOT be sent.
- **COMPUTER-FR-22**: Screen text recognition MUST use macOS Vision via the helper (macOS); on Windows it is unavailable
  and treated as "no OCR", never empty text.
- **COMPUTER-FR-23**: Background screen reading MUST pause on battery power on low-end (Windows) and ultra-low-end
  (all platforms) devices. An unknown battery state counts as mains power. Mid-range and high-end, and low-end
  macOS, are not paused by this rule.
- **COMPUTER-FR-24**: The OCR helper process MUST exit after 20 s idle on low-end (Windows) and ultra-low-end (all
  platforms) devices, and after 120 s otherwise.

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
| COMPUTER-AC-16 | Assistant proposal | It is not confirmed within the TTL | Nothing is created | test `resources/metis/src/main/features/assistants/assistant-service.test.ts` |
| COMPUTER-AC-17 | Background reader off | A background capture is requested | Refused, no frame | test `resources/metis/src/main/features/screen-observation/screen-observation.test.ts` |
| COMPUTER-AC-18 | A captured frame | A revocation (e.g. lock) happens before send | Frame is refused | test `resources/metis/src/main/features/screen-observation/screen-observation.test.ts` |
| COMPUTER-AC-19 | Windows host | OCR is requested | Unavailable, extract never called | test `resources/metis/src/main/features/screen-ocr/engine.win32.test.ts` |
| COMPUTER-AC-20 | Low-end or ultra-low-end device on battery | The background reader's gates are checked | It reports battery saver and pauses | test `src/main/features/screen-ocr/reader-gates.test.ts` |
| COMPUTER-AC-21 | Mid-range or high-end device on battery, or battery state unknown | The gates are checked | Reading is not paused | test `src/main/features/screen-ocr/reader-gates.test.ts` |
| COMPUTER-AC-22 | Low-end or ultra-low-end device | No screen frame has been read for 20 s | The OCR helper process exits | test `src/main/infra/process/ocr-frame-idle-tier.test.ts` |
| COMPUTER-AC-23 | Mid-range or high-end device | No screen frame has been read for 20 s | The helper stays; it exits at 120 s | test `src/main/infra/process/ocr-frame-idle-tier.test.ts` |

## Out of scope

- Connector and Microsoft 365 writes and their confirm cards (connectors area), beyond reusing the card here.
- Dictation and speech capture for commands (LISTEN).
- Screen capture for Ask prompts and Private View itself (OVERLAY).
- Native computer control, the task browser, screen marks and the walkthrough coach. They are removed.

## Open questions

- **Decided 2026-11-28**: native computer control, the task browser, screen marks and the walkthrough coach are removed.
- **Decided 2026-11-12**: Routines are removed.

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-11-28 | Removed computer control, the task browser and screen marks | — |
| 2026-12-16 | COMPUTER-FR-23..24: battery pause and 20 s OCR helper idle exit on low-end (Windows) and ultra-low-end (all platforms) devices | `004-low-end-windows-perf` |
