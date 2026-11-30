---
project: Métis
type: design-note
surface: In-app feedback report and work-item draft
status: active
---

# Feedback report

**Status:** Active. The form, the preview, and the work-item draft follow this note.

Settings, About opens the report. The tray item and the crash card open the same form.
Nothing is sent until the person clicks Send, Save report…, or Create ticket.

## Layout

The closed About tab shows one button: “Report a problem or suggest a feature”.
The form sits under that button. It has a three-way type control (Problem, Idea, Feedback),
a text box, two switches, Preview, and Send or Save report…, plus Cancel.

Preview lists the scrubbed words, each attached file’s name, size, and redaction count,
and the scrubbed file text, then the total size. A screenshot, when included, is the Métis window only.

The crash card is a toast: “Métis closed unexpectedly. Send a report?”
Review report opens the form. Not now closes the card. Neither button sends.

The operator drawer, for a validated report, shows the same attachment names and scrubbed log text.
When ticketing is configured it shows a draft (type, title, description, severity, logs, screenshot, factory)
and Create ticket. When it is not, the drawer says “Ticketing is not configured.” and has no Create ticket button.

## States

The form stays blank until the draft id returns. Empty, whitespace-only, and text over 4,000 characters
leave Send disabled. Include logs starts on for Problem and a crash, and off for Idea and Feedback.
Include a screenshot starts off.

Send is the label when a transport exists. Save report… is the label when transport is none.
The result line is Sent, Queued; it will send when Métis is online., Saved, or The report could not be sent.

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
The work-item description is the owner’s text, escaped.
Diagnostics are an attachment only when Include logs is on.
The token never appears in the draft, the error, or a log line.
