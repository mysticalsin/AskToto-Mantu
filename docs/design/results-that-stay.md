# Results that stay: ticks, imports, deletes and corrections

Status: Implemented

## Problem

Pressing every button in the running app showed results that did not last:

- A ticked action item of a saved meeting was open again after the meeting was reopened.
- An imported transcript was reported as imported, and History and search never showed it.
- Deleting one meeting emptied Mantu Intelligence for minutes, and every other meeting was read again.
- A published deal page kept saying "open" after the deal was won, and older pages kept the old name after a rename or a
  merge.
- A provider that answered with a server error was described as a problem with the person's network.
- A meeting file changed outside the app emptied Mantu Intelligence, and every meeting was read again.
- After "Accept" on a suggestion the two buttons came back, and a second click said "failed" about a value that was taken.

## Decision

- A tick is written into the saved summary, through the same path as a tag. It is not a new fact, so nothing is read again.
  If the save fails, the tick goes back and the card says so.
- Imported transcripts and Zoom recordings are saved as meetings. The result line also names empty files and items that
  could not be read or saved, and items older than the auto-delete limit, which are left out because the next sweep
  would delete them. One import runs at a time. A file called only by its date is titled "Imported Transcript" and that
  date. Files imported by an earlier version can be imported once more.
- A Zoom recording with audio only (no transcript, no chat) is not saved as a meeting. The result line counts such
  recordings and points to "Import meetings" in History, which turns audio into text (under a summary-only policy it
  says instead that the policy prevents recording import). Its folder is not remembered, so
  it is imported once it has a transcript. Placeholder meetings an earlier version made stay as they are.
- A dictation imported from an archive keeps the time it was dictated; an entry without a readable time gets the time
  of the import. A `flow.sqlite` database is read from a temporary copy (with its `-wal` file), so the source is not
  written to, and only the columns the importer knows are read.
- A line of an imported VTT or SRT file keeps its time: the file's date plus the time of its cue. Cue names, notes and
  style blocks are not spoken lines. Meetings imported before keep the times they have.
- A deleted or expired meeting is taken out exactly. The full refresh runs only when that could not finish.
- A meeting file changed outside the app is read again alone. Only a missing file still starts the full refresh.
- "Accept" and "Dismiss" stay off after a decision was taken, until the dashboard shows it.
- After a correction the click is answered at once and the pages that name or link to the record follow.
- The answer card says whether the fault is the provider's or the connection's.
- "Adjust estimate" opens the settings page that holds the estimate. It opened the AI models before.
- "Share" on a record says that sharing is not set up on this computer, instead of only "not available".
- A record that is gone names both reasons: it was merged, or none of its meetings counts for it any more, for example
  after a call type was changed to delivery.

No new screens, colours or controls.

## Where

- `src/renderer/src/components/review/review-recap.tsx`, `src/renderer/src/components/recap-section-parser.ts`: ticks
- `src/main/features/import/save-imported-meetings.ts`, `src/main/features/import/read-dictation-database.ts`,
  `src/renderer/src/features/settings/ImportHistoryCard.tsx`: imports
- `src/main/brain/ingest.ts` (`excise`), `src/main/ipc/recall-ipc.ts`: deletes
- `src/main/brain/publish-correction.ts`: pages after a correction
- `intelligence/src/components/AcceptSuggestion.tsx`: a suggestion on the dashboard
- `src/main/llm/retry.ts` (`transientSentence`): the sentence on the answer card
