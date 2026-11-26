# Tasks: Dismiss a field suggestion

Plan: [plan.md](plan.md). Tests first; each test names the spec scenario it covers.

## Phase 1: Shared model

- [x] T001 `src/shared/brain.ts`: `dismissed` on provenant fields, `isDismissedSuggestion()`, `field_dismiss` journal kind
- [x] T002 [P] Test: schema parses old files without `dismissed` and keeps it when present

## Phase 2: US1 + US2 (P1)

- [x] T003 Test (US1): dismiss a pending field → not pending, plain field at default, journal entry (audit without value: by code review, no IPC test)
- [x] T004 Test (US1 edge): dismiss refused when not pending / value changed; second dismiss is a no-op (journal-blocked path shares `readCorrectionsJournalSafe` with pins; not tested separately)
- [x] T005 Test (US2): re-extraction of the dismissed value stays non-pending; a different value becomes pending
- [x] T006 `merge-extraction.ts`: keep and honour `dismissed`; `mirrorProvenant()` for plain fields
- [x] T007 `corrections.ts`: `applyFieldDismiss`, `dismissEntityField`
- [x] T008 `field-provenance.ts`, `brain-ipc.ts`: dismiss path; pending check excludes dismissed
- [x] T009 [P] `publish-provenance.ts`, `BrainRecordPage.tsx`: dismissed never renders or reads as a suggestion

## Phase 3: US3 (P2)

- [x] T010 Test (US3): rebuild replays `field_dismiss`, idempotent; dismissal follows a merge to the survivor
- [x] T011 `corrections.ts`: replay case; merge fold unions `dismissed`

## Phase 4: Dashboard

- [x] T012 `intelligence/src/lib/brainAdapter.ts`: skip dismissed in `fieldState`, `amountFrom`, `closeDateFrom`
- [x] T013 `AcceptSuggestion.tsx`: Dismiss button; update its doc comment

## Phase 5: Close

- [x] T014 Typecheck (node, web, tests) and the brain test files
- [x] T015 Fold into `specs/brain/spec.md` (requirement + criteria); mark feature Built in `specs/README.md`
