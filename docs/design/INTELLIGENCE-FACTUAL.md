# Mantu Intelligence shows only what a meeting supports

Scope: the Intelligence window. It reuses the existing tokens and components; no new colours.

## Rule

A meeting no model has read is stored as its state only. Nothing is guessed from its text: no company, person, deal, promise, signal or topic. What older versions stored that way is removed after start, in batches, and the meeting is queued again. A name a person typed stays, with none of the guessed items. A record with a decision, mark, reason, done state, pin, edit or merge by a person is left exactly as it is, guessed items included, and the person's own files are not touched. The choice is saved with the pending removal, so a quit halfway spares the same records. Nothing is removed while one of those files cannot be read.

## Unread meetings

| State | Meaning | Today and Meetings |
|---|---|---|
| Waiting to be read | Queued for a model. Not a failure | Count, and "newest first, when the computer is idle". Listed with title, date, attendees |
| Could not be read | A read was tried and failed | Count, Stats link, Retry. Retry answers "Retry started." outside the status region |
| Connect an AI to read them | No AI is set up | Count and where to connect one. No Retry |

When an AI becomes ready (and at the first check after launch), rows that failed only for lack of an AI or network go back to waiting.

## Reading pace

Newest meeting first, up to three at once (one with a local model), paused while the computer is busy, with the existing retry back-off. Estimate, not measured: at 20 to 60 seconds a meeting, 300 meetings take about 35 to 100 minutes of idle time with three at once, or 2 to 5 hours one at a time.

## One company

The same letters, digits and `& + #` in any script, plus the same legal form in any spelling, is one record. A different or missing legal form is only suggested, in Accounts: "Same company? Acme / Acme Inc." with Merge and Keep apart. Merge is the journaled merge, with Undo while the app stays open (afterwards from the record page in Métis). Undo puts both records back, and the company name on every deal and person the merge renamed. It is refused when the merged record changed since: an edit, a mark or a newly read meeting.

The full dashboard draws one dot for each company and deal record. Its graph engine never merges two of them by a similar name. A group on
Relationships is named by its most connected account, else its most connected dot.

The promises of a merged or renamed person carry the kept name, and Undo puts the earlier one back. Where another person goes by the earlier name too, only the promises on the renamed or kept person's own record change. A rename to a name another
person, account or deal already has is refused on the record page: "Another person already has that name. Use "Merge into
another person" to join them."

## Facts

| What | How it looks |
|---|---|
| Win likelihood nobody reviewed | "Good (unconfirmed)" with the existing Accept control; no colour, no chart count |
| Stage not stated | "Stage unknown" |
| Account cadence with under 30 days since the first meeting | The number of meetings, and "a monthly rate needs 30 days of history" |
| Band, amount or date evidence not found in the transcript | The value stays, without the quote |
| Unread backlog | Counts every unread meeting, although the list stops at the newest 200 |
| Paraphrase | Plain text, no quote marks. "Quoted evidence" only when every item has a quote |

## Sources

Every fact with a source opens that meeting in Métis, at the passage when the words are found; otherwise the meeting, with a line saying the passage was not found. The page sends a file name and the words; the main process decides. A meeting that is deleted, confidential, outside the current account's index or unknown is neither opened nor named.

## Calendar events

When a recording starts, the app books it as the calendar event that is running or about to begin (if there is one), and
the saved meeting keeps that booking (`calendar_event` in its file). What was covered in a meeting is shown with that event
and with no other. Nothing is guessed afterwards from names, titles or days:

- A meeting without a booking is shown with no event: an unplanned call, an import, a recording started while the calendar
  could not be read, a draft recovered after a crash, and every meeting saved before version 2.22. The same goes for a
  recording that starts within five minutes of the next meeting while another one still runs: it may be either.
- When two recordings were booked as one event, the words of neither are shown with it, because a short call just before a
  meeting, or during one that did not take place, is booked as that meeting too.
- What an earlier version tied by likeness is shown only when the recording began during that event.
- The calendar memory keeps a mark (hash) of each recording. When a recording is removed, its words and its file name leave
  the calendar memory; the mark stays. A confidential meeting takes its words along and keeps its name there, because by
  that name an earlier version on another computer hides the event.
- The event of a confidential meeting is shown nowhere: the one it was booked as, and any other that ran when the recording
  began. That needs no mark, so it holds for a meeting that was confidential from the start.
- An interview leaves its mark only, never its words, and its event stands on no readable page.
- A rebuild reads every meeting again. The events, the marks and the list of forgotten people stay, because no meeting
  could bring them back; the words come back with each meeting.

Days and hours are those of the person's own clock.

## Due dates

The words said stay on screen. A date is added only when fixed rules, English or French, read one date from those words and the day of the meeting; otherwise the words stand alone. Computed on read, never stored.
