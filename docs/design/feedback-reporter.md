---
project: Métis
type: design-note
surface: In-app feedback report and work-item draft
status: implemented
---

# Feedback report

**Status:** Implemented. The form, the preview, the Settings entry points, and the work-item draft follow this note.

Settings exposes prominent Report issue buttons in the top header bar and pinned at the bottom of the left navigation rail on all 11 sections, alongside the About section entry point. The tray item and the crash card open the same form.
Nothing is sent until the person clicks Send, Save report…, or Create ticket.

## Layout

From any non-About Settings section, clicking the header "Report issue" button or the sidebar footer "Report issue / idea" button opens an inline modal containing `ReporterForm`. The modal's box is opaque (the Settings content colour), so
nothing of the page behind shows through the form. On About, clicking either button opens the About tab's single `ReporterForm` instance so two forms never mount simultaneously.

The closed About tab shows one button: "Report a problem or suggest a feature".
The form sits under that button. It has a three-way type control (Problem, Idea, Feedback), concise helper text saying what the button does on this computer (Operator service, mail draft or saved folder), with no person's name, a text box, two settings switches (the same rows as the rest of Settings, so on and off can be seen), Preview, and Send or Save report…, plus Cancel.

Preview lists the scrubbed words, each attached file's name, size, and redaction count,
and the scrubbed file text, then the total size. A screenshot, when included, is the Métis window only.

The crash card is a toast: "Métis closed unexpectedly. Send a report?"
Review report opens the form. Not now closes the card. Neither button sends.

The operator drawer, for a validated report, shows the same attachment names and scrubbed log text.
When ticketing is configured it shows a draft (type, title, description, severity, logs, screenshot, factory)
and Create ticket. When it is not, the drawer says "Ticketing is not configured." and has no Create ticket button.

## States

The form stays blank until the draft id returns. Empty, whitespace-only, and text over 4,000 characters
leave Send disabled. Include logs starts ON (`true`) by default across Problem, Crash, Idea, and Feedback, and stays on when switching segments unless the user toggles it off.
Include a screenshot starts off.

Send is the label when a transport exists (`operator` or `email`). Save report… is the label when transport is `none`,
which is also what a revoked computer gets.
The result line is Sent, Queued; it will send when Métis is online., Saved, or The report could not be sent.
"Sent" is only for a report Métis delivered itself. When it only opened or prepared a mail draft, the line says the report
is ready as a mail and is sent only when the person presses Send there, and the ticket card says "Not sent yet".
One way per report: on an enrolled computer a mail is opened only when the service refused the report. A report that
is sent or queued opens nothing, and its card names no mail recipient. A queued report that leaves the queue without
the service having taken it (refused, older than 14 days, or pushed out by five newer ones) opens its mail draft then,
never while Métis is listening. A revoked computer's queued reports are removed without a draft.

Closing the form before a successful send cancels the draft once. Escape cancels.
A second click while the first send is still running does nothing.

The crash card does not ask while listening, admitting, or capturing.
If it was already offered, it hides for that time and returns when capture is idle, without asking again.

## Motion and focus

The form uses the existing fade-up and `motion-reduce:animate-none`. The type control is a radiogroup.
The result line is aria-live polite. The report button, Send, Save, Cancel, and both crash actions
use `no-drag` and `focus-ring`.

## Privacy

The preview shows the bytes that would be attached, after redaction.
The renderer never sends a path, a URL, or raw file bytes.
The work-item description is the owner's text, escaped.
Diagnostics are an attachment only when Include logs is on.
The token never appears in the draft, the error, or a log line.
