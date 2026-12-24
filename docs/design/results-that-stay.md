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

## Decision

- A tick is written into the saved summary, through the same path as a tag. It is not a new fact, so nothing is read again.
  If the save fails, the tick goes back and the card says so.
- Imported transcripts and Zoom recordings are saved as meetings. The result line also names empty files and items that
  could not be saved. Files imported by an earlier version can be imported once more.
- A deleted meeting is taken out exactly. The full refresh runs only when that could not finish.
- After a correction the click is answered at once and the pages that name or link to the record follow.
- The answer card says whether the fault is the provider's or the connection's.

No new screens, colours or controls.

## Where

- `src/renderer/src/components/review/review-recap.tsx`, `src/renderer/src/components/recap-section-parser.ts`: ticks
- `src/main/features/import/save-imported-meetings.ts`, `src/renderer/src/features/settings/ImportHistoryCard.tsx`: imports
- `src/main/brain/ingest.ts` (`excise`), `src/main/ipc/recall-ipc.ts`: deletes
- `src/main/brain/publish-correction.ts`: pages after a correction
- `src/main/llm/retry.ts` (`transientSentence`): the sentence on the answer card
