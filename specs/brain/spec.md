# Brain

**Area id**: `BRAIN` · **Status**: Draft · **Last updated**: 2026-11-12
**Code** (under `resources/metis/`): `src/main/brain/`, `src/main/recall.ts`, `src/main/history-read.ts`,
`src/main/graphify.ts`, `src/main/intelligence.ts`, `src/main/memory-server/`, `src/main/memory-partition/`,
`src/main/features/user-memory/`, `src/main/features/data-rights/`, `src/main/ipc/{brain,brain-governance,recall,history,user-memory,data-rights,call-type}-ipc.ts`,
`src/preload/intelligence.ts`, `intelligence/src/`; renderer `BrainView.tsx`, `BrainRecordPage.tsx`, `ForgetPerson.tsx`;
`docs/asktoto-architecture.md` (C.5, C.6) · **UI rules**: `resources/metis/DESIGN.md` (Copy)

## Purpose

Turn the user's saved meetings into private, owner-scoped knowledge (people, accounts, deals, commitments), let them
search and correct it, remember what they explicitly ask Métis to remember, and erase a person or all their data on
request.

## Who uses it

| Role | Can |
|---|---|
| Signed-in user | Search saved meetings, open/delete them, run Update Intelligence, browse and correct the Brain view, forget a person, list/correct/delete user memory, preview/erase/export their data |
| Dashboard viewer | Open Mantu Intelligence in its own window; read the brain, request an index pass, set a call type, accept or dismiss a pending field suggestion |
| Organisation admin | Set the signed brain policy (recruiting on/off, retention months) |

## Requirements

**Knowledge extraction**

- **BRAIN-FR-1**: The system MUST derive brain records (person, account, deal, commitments, quotes) from saved meeting
  transcripts only, stored per verified owner partition (`.brain/` for the owner who adopted legacy data,
  `.brain-p-<id>/` for others, beside the meetings folder); saved transcripts are never changed by the brain.
- **BRAIN-FR-2**: The system MUST NOT extract a meeting that is marked confidential, explicitly personal, or a recruiting
  call when the admin policy excludes recruiting; a skipped meeting is recorded with its reason only.
- **BRAIN-FR-3**: Extraction with a cloud model MUST start only from an explicit "Update Intelligence" click or the
  scheduled index slots (06:00, 12:00, 18:00 in the user's local time zone, with one catch-up when a slot was missed); it MUST NOT
  push results to CRM, Outlook or MCP on its own.
- **BRAIN-FR-4**: With no usable provider, an index request MUST say so instead of reporting "up to date"; a failed
  extraction MUST stay visible as failed (with a bounded per-file reason) until it succeeds, and never blocks a meeting.
- **BRAIN-FR-5**: A full rebuild MUST ask first ("Rebuild Mantu Intelligence?", Cancel default), wipe only derived data,
  keep the user's corrections, and refuse to run while the corrections journal is locked by corruption.
- **BRAIN-FR-6**: The brain retention sweep MUST delete recruiting items past their retention date and brain data older
  than the policy's `brainRetentionMonths`, and a meeting expired this way MUST never be re-extracted.
- **BRAIN-FR-7**: Lint findings, ambiguous fields, contradicted pins and failed extractions MUST be listed under
  Attention and never resolved automatically; money and date values that are not verified MUST NOT be shown there.

**Brain view and corrections**

- **BRAIN-FR-8**: The Brain view MUST show counts, index progress, Attention, weekly meeting trends and opportunities,
  and offer Update Intelligence and "Open Settings" when no provider is ready.
- **BRAIN-FR-9**: On a record page the user MUST be able to rename (optionally adding an ASR correction so the old name
  is fixed in future transcripts), merge with undo, edit or pin a field, settle a commitment (open/kept/broken) or
  reject it, and set a deal outcome or decision (decision date no later than tomorrow).
- **BRAIN-FR-10**: Every brain write MUST be accepted only from the main window and only when signed in; signed out,
  reads return empty/sign-in answers and writes return "Sign in with your Mantu account first."
- **BRAIN-FR-11**: Restoring or deleting a preserved index copy and clearing the corruption lock MUST each ask first;
  Cancel changes nothing.

**Mantu Intelligence dashboard**

- **BRAIN-FR-12**: "Open Mantu Intelligence" MUST open a separate window placed clear of the overlay and inside the work
  area, and start one background index check; if the dashboard bundle is missing it MUST return a clear error.
- **BRAIN-FR-13**: The dashboard window MUST only reach the brain channels gated by the reader check (read, status,
  backfill, Update Intelligence, call types, recruiting, governance status, second pass, accept a pending field
  suggestion); it MUST NOT reach capture, keys, settings or transcripts, MUST NOT navigate or open new windows, and MUST
  follow the Private View (content protection) setting.
- **BRAIN-FR-14**: When the latest dashboard refresh fails, it MUST keep the last good data and say the refresh failed.

**Recall, history and graph**

- **BRAIN-FR-15**: History search MUST score saved meetings by keyword (title matches weigh more), cap the query at 200
  characters / 16 terms, return at most 25 hits with a snippet and say "Showing the top N matches." when cut; a newer
  search aborts the older one.
- **BRAIN-FR-16**: Deleting a meeting MUST ask first and then remove the transcript, its record edits, published card,
  extraction and graph artifacts (graph rebuilt from what remains); the audit names only a date-stamp reference.
- **BRAIN-FR-17**: "Delete all Métis data" MUST ask with the count of Métis meetings only and remove transcripts, the
  brain store, the wiki mirror, the graph and leftover stores (backup, voiceprints, import jobs, journals), reporting
  failure if any could not be removed; non-Métis files in the folder are left in place.
- **BRAIN-FR-18**: The knowledge graph (graphify) MUST refuse to build while transcripts are encrypted or any meeting is
  confidential, unless "Publish meeting intelligence" is on, in which case it builds from the confidential-free wiki
  mirror.

**Memory and data rights**

- **BRAIN-FR-19**: All brain, user-memory and recall reads and writes MUST use only the verified owner's partition; with
  nobody verified nothing is read or written, and another owner's data is never visible.
- **BRAIN-FR-20**: User memory MUST store an item only from the owner's own whole-turn "remember" command (typed or
  spoken) or Settings; meeting, screen or document content can never create a preference. Project context expires after
  30 days; preferences do not. The UI can list, correct and delete, never add.
- **BRAIN-FR-21**: A deleted or corrected memory item MUST NOT come back from a re-ingest or sync; only the owner saying
  it again restores it.
- **BRAIN-FR-22**: "Forget this person" MUST ask in two steps, then remove the person from every derived record, quote,
  commitment, call analysis, recruiting note, correction, mark and wiki page, keep transcripts, block re-adding them
  (hashed suppression list), and report counts only; a partial failure is reported as incomplete and can be retried.
- **BRAIN-FR-23**: Erasing all of the owner's data MUST be a preview / confirm pair (confirm echoes the preview hash,
  expires after 120 s, refused while a meeting records, one at a time) and leave a content-free receipt; items started
  before the erasure MUST never be written back.
- **BRAIN-FR-24**: Data export MUST write a bundle through a save dialog with a SHA-256 manifest, skip cloud-only
  meetings, and write nothing when the dialog is cancelled.
- **BRAIN-FR-25**: A dashboard reviewer MUST be able to dismiss a pending field suggestion. The dismissal MUST be
  journaled and replayed on rebuild (including through a later merge); the field MUST then be neither pending nor
  shown (its plain value falls back to the schema default), and the same value MUST never be suggested again for that
  field, while a different value still can. Refused when the field is not pending or changed since it was seen. The
  audit carries no value. (Feature `specs/001-dismiss-field-suggestion/`.)

## Acceptance criteria

| Id | Given | When | Then | Checked by |
|---|---|---|---|---|
| BRAIN-AC-1 | A meeting marked confidential | Ingest runs | It is skipped, nothing is extracted | test `resources/metis/src/main/brain/retention-stage.test.ts` |
| BRAIN-AC-2 | Admin excludes recruiting | An interview is ingested | It is skipped | test `resources/metis/src/main/brain/retention-stage.test.ts` |
| BRAIN-AC-3 | Index schedule armed | Time passes | Next run is the next 06/12/18 slot in the machine's local time zone, not a 60-minute poll | test `resources/metis/src/main/brain/intelligence-index.test.ts` |
| BRAIN-AC-4 | No usable provider | User clicks Update Intelligence | No-provider copy shown, never "up to date" | test `resources/metis/src/main/brain/intelligence-index.test.ts` |
| BRAIN-AC-5 | Brain with data | User picks Rebuild then Cancel | Nothing is purged | test `resources/metis/src/main/ipc/brain-ipc.test.ts` |
| BRAIN-AC-6 | A non-main window | It calls a privileged brain write | Refused before sign-in check or any brain access | test `resources/metis/src/main/ipc/brain-ipc.test.ts` |
| BRAIN-AC-7 | Deal record | User sets a decision dated after tomorrow | Refused; tomorrow is accepted | test `resources/metis/src/main/ipc/brain-ipc.test.ts` |
| BRAIN-AC-8 | Brain older than `brainRetentionMonths` | Retention sweep runs | Those meetings are retracted, entities included, nothing left under `.brain` | test `resources/metis/src/main/brain/retention-sweep.test.ts` |
| BRAIN-AC-9 | Overlay visible | Dashboard opens | Window is placed clear of the bar and inside the work area | test `resources/metis/src/main/intelligence-placement.test.ts` |
| BRAIN-AC-10 | Saved meetings | User searches | At most 25 hits; notice only when matches were left out | test `resources/metis/src/shared/recall-search.test.ts` |
| BRAIN-AC-11 | A saved meeting | User confirms delete | Transcript and derived residue removed, graph purged and rebuild scheduled, audit has no file name | test `resources/metis/src/main/ipc/recall-ipc.test.ts` |
| BRAIN-AC-12 | Folder with non-Métis files | User opens Delete all | Confirmation counts Métis meetings only | test `resources/metis/src/main/ipc/recall-ipc.test.ts` |
| BRAIN-AC-13 | Encryption on, publishing off | Graph build requested | Refused with the "Publish meeting intelligence" message | test `resources/metis/src/main/graphify.test.ts` |
| BRAIN-AC-14 | A person in several records | User forgets them | No trace in any store, others survive, receipt has counts and hash only | test `resources/metis/src/main/brain/forget-person.test.ts` |
| BRAIN-AC-15 | A forgotten person | A meeting naming them is re-extracted | They are suppressed before merge | test `resources/metis/src/main/brain/forget-person.test.ts` |
| BRAIN-AC-16 | A deleted memory preference | A derived re-ingest offers it again | It is refused; the owner can say it again | test `resources/metis/src/main/features/user-memory/user-memory-store.test.ts` |
| BRAIN-AC-17 | An ordinary question | Owner asks it | Nothing is remembered | test `resources/metis/src/main/features/user-memory/user-memory-turn.test.ts` |
| BRAIN-AC-18 | Erase preview issued | Confirm sent after 120 s, or during a recording | Refused, nothing erased | test `resources/metis/src/main/features/data-rights/service.test.ts` |
| BRAIN-AC-19 | Owner erased data | Same account signs in again | Assistants, user memory and brain partition are empty | test `resources/metis/src/main/features/data-rights/no-resurrection.test.ts` |
| BRAIN-AC-20 | Dashboard open | Latest refresh fails | Last good data stays with a "latest refresh failed" banner | by hand |
| BRAIN-AC-21 | A pending stage suggestion | The reviewer dismisses it | It is blanked, journaled and no longer pending | test `resources/metis/src/main/brain/field-dismiss.test.ts` |
| BRAIN-AC-22 | A value was dismissed | Later meetings repeat it | The field stays dismissed; a different value becomes pending | test `resources/metis/src/main/brain/field-dismiss.test.ts` |
| BRAIN-AC-23 | A dismissal in the journal | The brain is rebuilt, or its entity merged | The dismissal still holds; replay converges | test `resources/metis/src/main/brain/field-dismiss.test.ts` |

## Out of scope

- Saving, importing, recap and the meeting record itself (MEETINGS).
- Using brain/recall as answer context in Ask (overlay / ask area).
- The external memory server: only the client contract and tombstone guard exist; no endpoint is configured by default.

## Open questions

- **Decided 2026-11-12**: the dashboard is read-mostly by design: it may set a call type, start a pass and accept or dismiss a field suggestion, nothing else.
- **Decided 2026-11-12**: index slots follow each user's local time (06/12/18 local); built, see BRAIN-FR-4 and BRAIN-AC-3.
- **Decided 2026-11-12**: dismissing a field suggestion; built, see BRAIN-FR-25 (feature `specs/001-dismiss-field-suggestion/`).

## Changes

| Date | Change | Feature folder |
|---|---|---|
| 2026-11-12 | First version (baseline from code) | — |
| 2026-11-12 | Docs aligned with code; resolved doc gaps removed from open questions | — |
| 2026-11-12 | Owner decisions recorded; comment/doc gaps fixed | — |
| 2026-11-12 | Index slots follow local time (BRAIN-FR-4, BRAIN-AC-3) | — |
| 2026-11-12 | Dismiss a field suggestion (BRAIN-FR-25, BRAIN-AC-21..23) | `001-dismiss-field-suggestion` |
