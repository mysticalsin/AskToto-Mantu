# Meetings

**Area id**: `MEETINGS` · **Status**: Draft · **Last updated**: 2026-11-28
**Code** (under `resources/metis/`): `src/main/transcripts.ts`, `src/main/meeting-*.ts`, `src/main/features/meetings/`,
`src/main/features/meeting-record/`, `src/main/features/meeting-participant/`, `src/main/features/export/`,
`src/main/features/calendar/`, `src/main/features/handoff/`, `src/main/calendar.ts`, `src/main/calendar/`,
`src/main/import-*.ts`, `src/main/graph-transcript.ts`; renderer `MeetingRecordPanel.tsx`, `AgendaView.tsx`,
`ImportQueue*.tsx`, `ModeRecap.tsx`, `components/history/`
· **UI rules**: `resources/metis/DESIGN.md` (Summaries, Copy)

## Purpose

Keep each meeting as a private, durable record on the user's device: the saved transcript and recap, the structured
record of decisions and actions, imported recordings, exports, and the calendar around it.

## Who uses it

| Role | Can |
|---|---|
| Meeting attendee | Save, reopen and review meetings; edit the meeting record; import recordings; export a copy or recap PDF |
| Signed-in Microsoft 365 user | See today's Outlook agenda, get a "starting soon" notification, click Join, get Teams speaker names after the meeting |
| macOS user | Add an event to Apple Calendar after confirming it |
| Organisation admin | Set an escrow key, summary-only retention, managed meeting-participant service |

## Requirements

**Saving**

- **MEETINGS-FR-1**: The system MUST save each meeting as a Markdown file named `YYYY-MM-DD_HHMMSS-<slug>.md` in the
  chosen meetings folder, deduplicating names, with the recap's Title (when present) as the title and its Tags as topics.
- **MEETINGS-FR-2**: Transcripts MUST be encrypted at rest by default (`encryptTranscripts` on) as an AES-256-GCM
  envelope wrapped by the local keystore and, when an organisation escrow key is configured, also for that escrow; a
  packaged build MUST ignore an escrow key planted through the environment. Legacy v1 files MUST still open.
- **MEETINGS-FR-3**: With encryption on, no plaintext `index.md` row is written for the meeting.
- **MEETINGS-FR-4**: During a meeting an autosave draft MUST be kept (one per meeting, never overwriting another
  meeting's draft); at launch an orphan draft MUST be promoted to a saved meeting exactly once, keeping its original
  encryption state, and leftover drafts of an already saved meeting removed.
- **MEETINGS-FR-5**: Under a managed summary-only policy the saved meeting MUST omit the full transcript.
- **MEETINGS-FR-6**: When retention is set, the sweep MUST delete only regular, non-symlink files that Métis wrote
  (Métis frontmatter), aged by the date in the filename; a user's own note with a matching name is kept.
- **MEETINGS-FR-7**: Main MUST only read or write meeting files by a single `.md` basename inside the meetings folder.

**Recap and review**

- **MEETINGS-FR-8**: The recap MUST stay in the spoken language(s) unless a summary language is set, and MUST be shown as
  mode-specific section cards; unknown or repeated sections are shown in source order, never dropped, and model HTML is
  escaped.
- **MEETINGS-FR-9**: The meeting record MUST list decisions, open questions and actions, each with a transcript-range
  citation derived on every read (no model); an owner or due phrase survives only when the cited lines support it.
- **MEETINGS-FR-10**: The owner MUST be able to edit, add and delete record items; only the edits are stored, in an
  encrypted-capable sidecar whose name is a hash (never the title), deleted with the meeting.
- **MEETINGS-FR-11**: History MUST list saved meetings and mark rows that are cloud-only, not downloaded, locked or
  unavailable instead of failing silently.

**Import**

- **MEETINGS-FR-12**: The user MUST be able to import recordings by picker or drop; the renderer only gets opaque tokens,
  never paths, and is told how many picks did not start.
- **MEETINGS-FR-13**: Imports MUST queue as durable jobs, decoding one recording at a time; checkpoints MUST store
  encrypted transcript text, never decoded audio. Jobs found at launch MUST wait for an explicit Resume.
- **MEETINGS-FR-14**: An import MUST save the transcript, then generate a recap; a recap failure or a missing provider
  MUST keep the transcript and show the job done with the recap error. Cancelling during the recap MUST delete the saved
  meeting.
- **MEETINGS-FR-15**: Under a summary-only policy, import MUST be refused with a fixed message and held jobs MUST stay
  visible with Resume disabled.
- **MEETINGS-FR-16**: The large Whisper model MUST be used for imports only on machines with at least 16 GiB RAM and
  5 GiB free at decode time.

**Export, calendar, handoff**

- **MEETINGS-FR-17**: Every export (meeting copy, recap PDF, diagnostics) MUST go through a save dialog and destination
  preview, never overwrite silently (keep both, replace, cancel), write atomically, and record a content-free receipt
  with the SHA-256 of the bytes written.
- **MEETINGS-FR-18**: The agenda MUST show today's Outlook events read-only through Microsoft Graph in the user's time
  zone, offer a connect action when consent is missing, and keep only `https` join links. Settings → Identity shows
  this same agenda beside Microsoft and Dust sign-in and loads it when that tab opens. The read is the Entra session
  (`Calendars.Read` via `calendarToday`). A skipped seat shows "Sign in to enable" and does not start a connection.
- **MEETINGS-FR-19**: With meeting notifications on (default off), the app MUST notify once per event in the minute
  before it starts, stating the real time left; clicking reveals the overlay and starts nothing. Settings → Meetings
  "Meeting alerts" MUST show off when Microsoft is not signed in, with the sentence "This stays off until Microsoft
  sign-in is set up below." The saved choice MUST be left as it is. "Managed by your organization" MUST show only when
  `meetingNotifications` is managed.
- **MEETINGS-FR-20** (macOS): Adding an event to Apple Calendar MUST go through the confirmation card, and counts as
  created only when the calendar's readback matches what was confirmed.
- **MEETINGS-FR-21**: A `metis://handoff` link MUST be checked (shape, size, origin allowlist, time window, digest,
  single-use nonce, rate limit) before a confirmation card proposes one note; the payload is data, never an instruction.

**Teams and the meeting participant**

- **MEETINGS-FR-22**: Métis MUST NOT join Teams meetings by itself: no calling API, no main-process join, no
  auto-join setting. Agenda Join stays a link the user clicks.
- **MEETINGS-FR-23**: After a Teams meeting, speaker names from the Teams transcript MAY be added when the account can
  read it; any failure leaves the saved meeting unchanged.
- **MEETINGS-FR-24**: The meeting-participant note-taker MUST be off unless the user opted in; without opt-in no request
  is made, and turning it off withdraws everything tracked. Delivered notes are filed once under `Inbox/` in the
  meetings folder.
- **MEETINGS-FR-25**: Five minutes before a meeting, the app MUST show a pre-meeting recap for that meeting when the
  matching reminder is on. The recap is the existing pre-call brief (`composeBrief`), plus a company headline only when
  one was already fetched. It MUST NOT invent a headline, an attendee, or a Spotlight result. An empty brief MUST say
  only what is already known (title, start, company when the notes had one) and that nothing else is on file. External
  meetings are on by default. Internal meetings are off until the user turns them on. External means an attendee domain
  is not the allowed email domain stored in Settings → Meetings. When that domain is empty, the meeting is external.
  The saved Live coach switch stays off.

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| MEETINGS-AC-1 | Encryption on | A meeting is saved | The file holds no plaintext transcript or recap and reopens correctly | test `src/main/transcripts.test.ts` |
| MEETINGS-AC-2 | Packaged build with an escrow key in the environment | A meeting is saved | No escrow wrap is written | test `src/main/transcripts.test.ts` |
| MEETINGS-AC-3 | Same title saved twice | Second save | A distinct dated filename is used | test `src/main/transcripts.test.ts` |
| MEETINGS-AC-4 | An orphan draft from a crash | App relaunches twice | One meeting is recovered, never a duplicate | test `src/main/transcripts.test.ts` |
| MEETINGS-AC-5 | Managed summary-only profile | A meeting is saved | The Full transcript section is omitted | test `src/main/transcripts.summary-only.test.ts` |
| MEETINGS-AC-6 | A user note named like a meeting, without Métis frontmatter | Retention sweep runs | The note is kept | test `src/main/meeting-retention.test.ts` |
| MEETINGS-AC-7 | A recap with a repeated heading | Recap is shown | Both bodies are shown; none is overwritten | test `src/renderer/src/components/ModeRecap.test.tsx` |
| MEETINGS-AC-8 | A record action whose owner is not in the cited lines | Record is built | Owner is dropped | test `src/main/features/meeting-record/build-record.test.ts` |
| MEETINGS-AC-9 | Owner edits an item's text | Edit is saved | Only the changed fields are sent | test `src/renderer/src/components/MeetingRecordPanel.test.tsx` |
| MEETINGS-AC-10 | Import, recap provider fails | Transcription finishes | Job is done with the saved file and a visible recap error | test `src/main/import-jobs.test.ts` |
| MEETINGS-AC-11 | Import running its recap | User cancels | The saved meeting is deleted | test `src/main/import-jobs.test.ts` |
| MEETINGS-AC-12 | A held import, summary-only policy in force | Queue is shown | Job is visible, Resume disabled | test `src/renderer/src/components/ImportQueueSection.test.tsx` |
| MEETINGS-AC-13 | Export target already exists | User exports | Keep both, replace or cancel is offered; cancel leaves the file intact | test `src/main/features/export/export-service.test.ts` |
| MEETINGS-AC-14 | Calendar event with a `javascript:` join URL | Agenda loads | The link is dropped; `https` Teams links are kept | test `src/main/calendar.test.ts` |
| MEETINGS-AC-15 | Notifications on, event in 45 s | Two notifier ticks run | One notification "starts in less than a minute" | test `src/main/calendar/meeting-alert.test.ts` |
| MEETINGS-AC-16 | A replayed handoff link | It is opened | It is refused and no card is shown | test `src/main/features/handoff/handoff.test.ts` |
| MEETINGS-AC-17 | Source tree | Contract check runs | No Teams calling/join API, no auto-join key; Join is a user-click link | test `src/main/teams-auto-join-disposition.contract.test.ts` |
| MEETINGS-AC-18 | Meeting participant opt-in off | A register is attempted | It is refused `not_opted_in` and no request is sent | test `src/main/features/meeting-participant/service.test.ts` |
| MEETINGS-AC-19 | macOS, Apple Calendar permission granted | User confirms "Add to calendar" | Event is reported created only after readback matches | by hand |
| MEETINGS-AC-20 | Settings → Identity | The tab source is checked | Microsoft, Dust, and today's agenda are on that tab; the agenda is AgendaView with its own heading off | test `src/renderer/src/lib/microsoft-account-shared.contract.test.ts` |
| MEETINGS-AC-21 | Fresh settings, a meeting five minutes away | The reminder timer ticks | External reminders are on and internal reminders are off. The timer fires at five minutes, not at six. An empty company domain counts as external | test `src/shared/pre-meeting-audience.test.ts`, `src/main/infra/scheduler/coach-brief-schedule.test.ts` |
| MEETINGS-AC-22 | Microsoft not signed in, meeting alerts saved on | The Meetings switch is derived | It shows off, does not save, and shows the managed chip only when `meetingNotifications` is managed | test `src/renderer/src/features/settings/meeting-alerts-copy.test.ts` |

## Out of scope

- Live capture, transcription and in-meeting assistance (LISTEN).
- The brain / Mantu Intelligence index and search across meetings (brain area), beyond History listing saved meetings.
- Joining Teams meetings or capturing calls through Teams media APIs.

## Open questions

- **Decided 2026-11-12**: the meeting-participant note-taker is out of scope for 2.12 and stays dormant (off, no UI)
  until a later decision allows Teams auto-join.

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Decisions recorded; comment/doc gaps fixed | — |
| 2026-11-27 | Identity shows the same today's agenda beside Microsoft and Dust | — |
| 2026-11-27 | Five-minute pre-meeting recap, external on and internal off (MEETINGS-FR-25) | — |
| 2026-11-28 | Meeting alerts stay off until Microsoft sign-in, and that lock is not an organisation chip (MEETINGS-FR-19, MEETINGS-AC-22) | — |
