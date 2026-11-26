# Implementation Plan: Dismiss a field suggestion

**Spec**: [spec.md](spec.md) · **Date**: 2026-11-12 · **Code root**: `resources/metis/`

## Summary

Remember dismissed values on the field itself (`dismissed: T[]` on every provenant field), record each dismissal as
a new corrections-journal entry `field_dismiss` applied by one shared function (live and replay), and teach the
four "is this pending / does it render" readers plus the merge to treat an `extracted` value that is in its own
`dismissed` list as neither pending nor shown.

## Research and decisions

| Question | Decision | Why |
|---|---|---|
| New provenance state `dismissed`, or a list? | List: optional `dismissed: T[]` (default `[]`, max 10) on `provenantFieldSchema` | A new enum value makes older app versions fail to parse the entity file (zod enum). An unknown key is stripped instead: an older version just shows the suggestion again, it never breaks. |
| When is a field "dismissed"? | `state === 'extracted'` and its `value` is in `dismissed` (field equality: `eqStrict` / `eqVelocity` / `eqAmount`) | A human pin/edit/verify always wins, with no extra code. |
| What does the plain field show after dismiss? | Its schema default: `role`/`account`/`win_likelihood_band` → null, `stage` → `''`, `sector` → `'other'`, `velocity` → no-hard-date-found | Resolves the old "no empty value" blocker; `amount`/`close_date` never render while `extracted` anyway (strict numeric gate). |
| Later extraction of the same value | `mergeProvenant` ignores an incoming value that is in `dismissed` (keeps current, no superseded push) | FR-004, SC-002. |
| Later extraction of a different value | Normal merge; the new value is `extracted` and not in `dismissed`, so it is pending | FR-004. |
| Journal entry | `{ kind: 'field_dismiss', payload: { kind, id, field, value } }`; payload value is the dismissed value (needed for replay) | Same pattern as `field_update`; the journal already holds meeting-derived values for pins. |
| Audit | `brain.entity.field_decision` with `{ kind, field, decision: 'dismiss' }`, no value | Constitution IV, FR-007. |
| Merge of two entities | The merge fold (`corrections.ts` ~1060-1100) unions both sides' `dismissed` lists and mirrors through the same helper | US3 scenario 2. |
| Undo | None (owner, 2026-11-12) | Clarification. |

## Touched files

| File | Change |
|---|---|
| `src/shared/brain.ts` | `dismissed` on `provenantFieldSchema` and `ProvenantField`; `isDismissedSuggestion()`; `field_dismiss` journal kind |
| `src/main/brain/merge-extraction.ts` | `mergeProvenant` keeps `dismissed` and ignores dismissed incoming values; plain mirrors use `mirrorProvenant()` |
| `src/main/brain/corrections.ts` | `applyFieldDismiss` (+ dry run), public `dismissEntityField` (journal-first, locked), replay case, merge-fold union + mirror |
| `src/main/brain/field-provenance.ts` | pending check excludes dismissed; `dismissIsStale` |
| `src/main/ipc/brain-ipc.ts` | `brainFieldDecision` dismiss path calls `dismissEntityField` |
| `src/main/brain/publish-provenance.ts` | soft gate false for a dismissed suggestion |
| `src/renderer/src/components/BrainRecordPage.tsx` | dismissed field not "clickable suggestion" |
| `intelligence/src/lib/brainAdapter.ts` | `fieldState` / `amountFrom` / `closeDateFrom` skip dismissed suggestions |
| `intelligence/src/components/AcceptSuggestion.tsx` | Dismiss button next to Accept |

## Constitution check

- II boundaries: the dashboard keeps `assertBrainReader` + `requireAuth`; no new channel. ✅
- IV privacy: no value in audit or logs. ✅ VI real behaviour: the "not supported" refusal is replaced by a real
  write. ✅ VIII: tests first; typecheck. ✅
- `brain/spec.md` gains the requirement and criteria when the feature lands (fold-back).
