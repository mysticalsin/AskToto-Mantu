---
project: Métis
type: design-note
surface: End-to-end report issues, crash logs, email dispatch, and agent-approvable ticket pipeline
status: implemented
---

# Feedback Issue & Agent-Approvable Ticket Pipeline

**Status:** Implemented.

## Goal

Give every Métis user a 1-click path from any Settings section to report a bug, crash, or feature suggestion with redacted crash logs and diagnostics included by default, notify both canonical owners (configured in `src/shared/feedback-recipients.ts`), and produce a structured local ticket that the primary or secondary product owners can approve for agent execution.

## Architecture

1. **Canonical Recipients (`src/shared/feedback-recipients.ts`)**
   - `DEFAULT_FEEDBACK_RECIPIENTS = ['<primary-owner-email>', '<secondary-owner-email>']` (actual defaults live in `src/shared/feedback-recipients.ts`)
   - `DEFAULT_FEEDBACK_EMAIL_CSV = '<primary-owner-email>,<secondary-owner-email>'`
   - `parseFeedbackRecipients(raw)` splits comma/semicolon lists, validates safe email syntax with fail-closed rejection of line breaks, whitespace, and HTML/header injection, and falls back to the canonical recipients when `raw` is `null`, `undefined`, or blank.
   - Consumed by `AboutTab.tsx` (without placing literal email addresses inside `AboutTab.tsx`), `ReporterForm.tsx`, `operator/src/feedback/notifier.ts`, and `ticket-email-dispatch.ts`.

2. **Prominent Entry Points & Default Log Inclusion**
   - `SettingsRoot.tsx` exposes `data-settings-report-issue="header"` (in the top header bar beside Search) and `data-settings-report-issue="sidebar"` (pinned footer at the bottom of the `w-[188px]` `.cl-sidebar` rail).
   - Clicking either button on non-About tabs opens `SettingsReportModal.tsx` directly over the right pane; on About it routes to `AboutTab`'s single `ReporterForm` via `requestReporter('bug')` so duplicate forms never mount.
   - `ReporterForm.tsx` initializes `includeLogs` to `true` across all report types (`bug`, `crash`, `feature`, `feedback`) and keeps it on when switching segments until the user explicitly toggles the switch.

3. **Redacted Crash & Diagnostics Capture**
   - `collectDiagnosticsBundle` (`src/main/features/export/diagnostics-bundle.ts`) and `buildFeedbackReport` (`src/main/features/feedback/report-builder.ts`) include `main.log`, `crash-*.log`, `crash-state.json`, `responsiveness-report.json`, `renderer-error*.log/.json`, and `boot-incomplete.json`, all scrubbed through `redactDiagnosticsText`.
   - Meeting transcripts, `.brain/`, wiki mirror, and `settings.json` remain strictly excluded.

4. **Local Ticket Materialization & Email Handoff (`ticket-email-dispatch.ts`)**
   - Computes deterministic ticket ID `MFB-${reportId.slice(0, 8).toUpperCase()}`.
   - Writes `<userData>/feedback-tickets/${ticketId}.json` (`schema: 'metis.feedback.ticket.v1'`, `status: 'pending_approval'`, `agentSpec.targetTag: 'metis-factory'`, `agentSpec.mode: 'build-feature' | 'fix-bug'`).
   - Writes `<downloads>/Metis-Ticket-${ticketId}/` containing `ticket.json`, `report.json`, `diagnostics.log`, and optional `screenshot.jpg`.
   - Opens a bounded URL-encoded `mailto:<primary-owner-email>,<secondary-owner-email>?subject=...&body=...` URL (`<= 1,900` chars) via a settled `shell.openExternal(...).catch(() => undefined)` call.
   - Wired through `support-wiring.ts` into `registerFeedbackIpc`, adding `'email'` transport availability when Operator enrollment is absent so users always get a working `Send` action, while enrolled installs send to Operator and save the local ticket folder best-effort; they open a mail draft only when Operator refused the report.

5. **Owner Approval CLI (`approve-ticket.ts` & `scripts/feedback/approve-ticket.mjs`)**
   - `node scripts/feedback/approve-ticket.mjs --list [--user-data <dir>]` lists local tickets.
   - `node scripts/feedback/approve-ticket.mjs --approve MFB-XXXXXXXX --by <primary-owner-email> [--user-data <dir>]` validates ticket ID and approver email, transitions `pending_approval` to `approved_for_agent`, and writes `<userData>/feedback-tickets/agent-tasks/${ticketId}.task.json` and `${ticketId}.task.md` for factory/swarm execution.

6. **Operator Notifier (`operator/src/feedback/notifier.ts`)**
   - Defaults to `DEFAULT_FEEDBACK_EMAIL_CSV` when `FEEDBACK_NOTIFY_TO` is undefined, supports multiple comma-separated recipients (one `mail.send` per recipient), rejects line-break or invalid recipient injection, and includes the report kind, optional scrubbed excerpt, and direct approval link (`Approve & create agent ticket: ${origin}/#feedback`).
