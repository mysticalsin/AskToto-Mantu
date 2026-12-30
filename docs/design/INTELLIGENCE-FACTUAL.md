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
Relationships is named by its most connected account, else its most connected dot. Its colour goes by its place among the groups shown, so two groups
share one only when there are more groups than colours. In a large graph a group keeps its colour when an account is picked, and a search result of a
group not drawn has one too.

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
  could not be read, a draft recovered after a crash. The same goes for a recording that starts within five minutes of the
  next meeting while another one still runs: it may be either.
- A meeting saved before version 2.22 has no booking. What that version tied by likeness is shown only when the recording
  began during that event.
- When two recordings were booked as one event, the words of neither are shown with it, because a short call just before a
  meeting, or during one that did not take place, is booked as that meeting too. A recording that is not stored counts.
- The calendar memory follows the calendar. Métis looks when Mantu Intelligence opens or a Review shows its people, and
  when the live coach searches the brain, every half hour at most. A question in Ask starts no look. A look covers 90
  days back and one day ahead, or as far back as the newest 150 events go. What the calendar says of an event replaces
  what it said before, so a person taken off the invitation leaves too. What a recording left on the event stays. An
  event that is cancelled or declined now, or missing there (called off, moved or renamed), leaves the memory, unless it
  was recorded: then it took place. A recording counts from its start while the app runs, by its booking, and later once
  its meeting was read. An event that a look finds private leaves in any case. A look without an answer, or with an
  empty one, changes nothing. An event that no look has seen yet comes from the booking when its meeting is read, but
  only if the calendar was not read since the recording began. After that the calendar decides.
- Métis learns of a change only by a look, also when an event is made private. An event is known by its start and its
  title. So one that was recorded, and later renamed or moved, stands there twice. It can be missing with what was
  covered if a look came between that change and the reading of its meeting: when no look had seen it before, or when
  the app was closed in between. The meeting itself is read as always. An entry of a recorded event that was renamed and
  made private in one step stays until it is 180 days old, like that of an event made private when no look reaches back
  to it any more.
- The calendar memory keeps a mark (hash) of each recording. When a recording is removed, its words and its file name leave
  the calendar memory; the mark stays. A confidential meeting takes its words along and keeps its name there until the
  next rebuild, because by that name an earlier version on another computer hides the event.
- The event of a confidential meeting is shown nowhere: the one it was booked as, and any other that ran when the
  recording began, since a renamed event cannot be told from a second one. The calendar memory keeps one note per
  confidential recording: the moment it began and its booking, both from the meeting's own file. While that file exists
  the note follows it: when the mark is set or taken off, when the meeting is read, before it is deleted, and at each look
  at the calendar (every half hour at most) for a mark that was changed outside Métis or by an earlier version. So the
  event stays hidden in every time zone, under a new title, and after the meeting is gone. A note is kept for 180 days,
  like the events, and "Delete all my data" removes it with everything else. Until there is one, the time in the name of
  the file decides, on the clock of this computer.
- A file that gives no answer, as when it is only in the cloud, counts as confidential while it exists. When it is deleted,
  it gets a note made from its name, unless the brain holds what was read in the meeting: marking one takes that out.
- An earlier version that uses the same folder on another computer writes the calendar memory back without the notes. The
  next look at the calendar makes them again for every meeting whose file can be read. For a deleted one nothing can: its
  event shows again, as it always does in that version.
- While the company has the brain switched off, nothing of a meeting enters the calendar memory but that note.
- An interview, a personal call and a meeting the company leaves out leave their mark only, never their words, and their
  event stands on no readable page.
- A rebuild takes the words off the events, then reads every meeting again, and each brings its words back. The events, the
  marks, the notes and the list of forgotten people stay, because no meeting could bring them back. A rebuild that is
  refused at its start takes nothing away. One that has to stop later leaves the words off until it is run again.
- A forgotten person does not come back when the calendar is read again: not as an attendee, also under another address
  made of their full name, and not in a title. An event whose title named them is called "Past meeting".

Days and hours are those of the person's own clock.

## Due dates

The words said stay on screen. A date is added only when fixed rules, English or French, read one date from those words and the day of the meeting; otherwise the words stand alone. Computed on read, never stored.
