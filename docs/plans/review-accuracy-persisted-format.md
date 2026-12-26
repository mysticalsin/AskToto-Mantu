# Review accuracy: persisted transcript timing

Head this plan starts from: `09a4f596`. The clock must stay `HH:MM:SS`, the same bytes `514c24b9` already matches. Sub-second precision is an extra frontmatter field, `offset_ms`.

## (1) Old readers ignore the new field

`offset_ms` is one frontmatter line, for example `offset_ms: [36000000,36000500]`. It is not a new key on a transcript line and not a new key on the speech frame.

Parsers on `514c24b9`:

- `resources/metis/src/main/features/meetings/meeting-document.ts` lines 67-73, `readMeetingFields`. Every `key: value` line whose key matches `[a-z_]+` is copied into a map. There is no allow-list and no rejection of an unknown key. `offset_ms` is stored and never read.
- The same file, lines 94-106, `setMeetingField`. A line whose key is not the one being edited is copied through (`if (!isKey(line)) lines.push(line)`). A recap edit, rename, or confidential flag does not delete `offset_ms`.
- `resources/metis/src/main/recall.ts` lines 536-545. A notes re-save calls `setMeetingField` only for `recap_edited` and `recap_status`. The transcript tail is left as bytes (lines 509-520).
- `resources/metis/src/main/recall.ts` lines 554-560 and the transcript rewrite that follows. A speaker-name rewrite replaces the `## Full transcript` section and leaves the frontmatter block untouched, so `offset_ms` stays.
- `resources/metis/src/main/features/meetings/legacy-transcript.ts` line 22. The line pattern is `**[HH:MM:SS]` and then a speaker. It does not look at frontmatter. Clocks that stay `HH:MM:SS` all match.
- `resources/metis/src/main/features/meetings/speech-provenance.ts` line 14 and lines 227-239. The speech frame is strict: the payload keys must be exactly `clocks,lines,transcriptSha256,version`, and each clock must be `HH:MM:SS`. `canonicalLines` (lines 73-74) refuses a line object that carries a key outside `TRANSCRIPT_LINE_KEYS`. That is why the milliseconds are not stored on the line or inside the frame. Frontmatter is outside that check. With clocks left as `HH:MM:SS`, the frame still validates.

What a full rebuild drops: `save-identity.ts` line 30 calls `composeSavedMeeting`, and `meeting-save-document.ts` lines 31-49 write a fixed field list. `514c24b9` does not copy unknown frontmatter into that list. A full rewrite from an old app drops `offset_ms`. The line clocks it writes are still `HH:MM:SS`, so the file stays readable. That is a loss of the extra precision, not a corrupt transcript.

## (2) New readers handle old files

A file from `514c24b9` has no `offset_ms`. The reader uses the clock. A missing fraction is 0 ms. Each stored value is that line's full offset from local midnight, `h*3600000 + m*60000 + s*1000 + ms`. A segment is read with a digit loop and must match `/^\d{1,8}$/`, so the largest value is 99999999. The reader applies an offset only when the array count equals the line count and `floor(offset_ms/1000)` equals that line's total clock seconds `h*3600+m*60+s`. The check is per line. A seconds mismatch, or a value past 8 digits, leaves that line on whole seconds and leaves the other lines alone. A segment that is not decimal digits (empty, a sign, an exponent, hex, a fraction, whitespace, or Unicode digits) makes the array unusable, and every line keeps its clock. `offset_ms` is advisory, unauthenticated, and display-only. Any future export, seek, or attestation that uses it needs its own review or hash coverage.

History and Review still share one measured length. `duration_ms` was already on `514c24b9`. Review uses `reviewDurationSeconds`. History uses `meetingLengthLabel`, which prefers `duration_ms` and otherwise the saved minute count. A 7 second meeting is `0:07` in both. An old file with only `duration_min` still shows minutes.

## (3) Round-trip through an old app

Opening and editing notes, renaming, or toggling confidential keeps the transcript bytes and keeps `offset_ms`, because those paths use `setMeetingField` and do not rebuild the field list.

A full `rewriteSavedMeeting` on `514c24b9` drops `offset_ms`. It does not corrupt the lines: every line is still `**[HH:MM:SS]**` plus its text. The new app then falls back to whole seconds.

## (4) Rollback

Revert the commits that add `offset_ms`. Files written before them still open. Files written with `offset_ms` still open on `514c24b9`, because that build never required the field and the clocks are still `HH:MM:SS`.

Residual, accepted: a full rewrite on `514c24b9` drops `offset_ms`. Sub-second precision on that file is then gone. The lines stay at whole seconds and are not corrupt. Rollback by revert is accepted. Lines past about 27.7 hours need more than 8 digits, so they fall back to whole seconds. That precision loss is an accepted residual. `offset_ms` stays advisory, unauthenticated, and display-only.

CONSENSUS:

Devin: AGREED, conditional: (1) a stale offset_ms is never applied: the reader uses an offset only when its count matches the lines AND floor(offset_ms/1000) equals that line's HH:MM:SS seconds; otherwise it falls back to the clock (old-app transcript edits keep frontmatter, so this guard is required), with a red test and a mutant that applies an inconsistent offset; (2) malformed offset_ms (non-numeric, negative, non-array, duplicate key) falls back without throwing, tested; (3) a cross-version test runs the 514c24b9 readMeetingFields/setMeetingField/legacy-transcript/speech-frame code on a head-written file and a full old rewrite falls back to whole seconds; (4) the precision loss on a full old-app rewrite is accepted as a documented residual; rollback by revert accepted. Final AGREED binds to my exact-head verifier PASS on the head that carries (1)-(3).

Sentinel (security): AGREED with notes at 20c2cca06ae55d6642be417b2a5624b0a2eced71, confidence 0.85, bound to commit only. Forged offset_ms is display-only (max 999 ms shift within its own second), ignored by a valid speech frame; no new tamper/provenance gap. Notes F1-F3 folded in.

Fix loop 2, agreed by Devin and Sentinel: `offset_ms` stores each line's full offset, capped at 8 digits, and the seconds guard compares `floor(offset_ms/1000)` with `h*3600+m*60+s`.

`offset_ms` is advisory and unauthenticated. Any future export, seek, or attestation that uses it needs its own review or hash coverage.
