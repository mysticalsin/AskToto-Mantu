# Feature Specification: Dismiss a field suggestion

**Feature Branch**: `ai/test-package` (work stays on the topic branch)
**Created**: 2026-11-12
**Status**: Built 2026-11-12; folded into `specs/brain/spec.md` (BRAIN-FR-25)
**Area**: `specs/brain/spec.md` (BRAIN) · **Input**: Owner decision 2026-11-12: "Dismissing a field suggestion
answers 'not supported yet' → implement dismiss."

## Context (today)

The brain extracts field values about people, accounts and deals from meetings (role, organisation, sector, stage,
band, velocity, deal amount, close date). A machine-extracted value has provenance state `extracted`: the dashboard
shows it with an Accept chip (non-numeric fields may also show the value itself; amounts and dates never do).
Accept pins the value unchanged (state `pinned`, through the corrections journal). Dismiss is refused with
"Dismissing a suggestion is not supported yet." (`src/main/ipc/brain-ipc.ts`, `brainFieldDecision`).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Reject a wrong suggestion (Priority: P1)

A reviewer sees a suggested value that is wrong (a misheard sector, an amount from another deal) and dismisses it.
The suggestion disappears from the dashboard's pending review and is not shown as fact anywhere.

**Why this priority**: it is the whole feature; today the reviewer has no way to clear a wrong suggestion except
pinning a different value by hand.

**Independent Test**: with one field in state `extracted`, send a dismiss decision for it; the field is no longer
pending, nothing renders it as fact, and the journal holds one dismissal entry.

**Acceptance Scenarios**:

1. **Given** a field with a pending suggestion, **When** the reviewer dismisses it, **Then** the call succeeds, the
   field is no longer listed as pending, and the dismissal is audited (`brain.entity.field_decision`, decision
   `dismiss`) without the field's value in the audit record.
2. **Given** a field the reviewer already dismissed, **When** the dashboard reloads, **Then** the suggestion is
   still gone.
3. **Given** the suggestion changed since the reviewer opened it (a newer extraction landed), **When** they
   dismiss the value they saw, **Then** the call is refused with the existing "value changed" error and nothing
   is written.

---

### User Story 2 - A dismissed value does not come back (Priority: P1)

Later meetings repeat the same wrong value. The reviewer does not see it suggested again for that field.

**Why this priority**: without it, dismiss is undone at the next intelligence pass (three times a day).

**Independent Test**: dismiss value V on a field, then ingest an extraction that proposes V again; the field is not
pending. Ingest an extraction that proposes a different value W; the field is pending with W.

**Acceptance Scenarios**:

1. **Given** value V was dismissed on a field, **When** a later extraction proposes V for that field, **Then** the
   field does not become pending again.
2. **Given** value V was dismissed, **When** a later extraction proposes a different value W, **Then** W is shown
   as a new pending suggestion.

---

### User Story 3 - Survives a rebuild (Priority: P2)

An administrator rebuilds the brain from the meetings ("rebuild all"). Dismissals the reviewer made are still in
effect afterwards, exactly as pins, renames and merges already are.

**Why this priority**: the corrections journal's core promise is that a rebuild converges to the corrected state.

**Independent Test**: dismiss a value, run a rebuild; the field is still not pending with that value, and running
the rebuild twice gives the same result.

**Acceptance Scenarios**:

1. **Given** a dismissal in the journal, **When** the brain is rebuilt, **Then** the dismissed value is not pending.
2. **Given** a dismissal whose entity was later merged into another, **When** the brain is rebuilt, **Then** the
   dismissal applies to the surviving entity's field.

### Edge Cases

- Field is not pending (already pinned, edited or verified): dismiss is refused with "This field is not pending
  review." and nothing changes, same as Accept.
- Field has no suggestion at all: refused with the existing "has no pending suggestion" error.
- Fields without a null value: the shown field falls back to its schema default (`sector` → `other`, `stage` → empty,
  `velocity` → no hard date found); `deal.amount` / `close_date` never render while unconfirmed anyway.
- The corrections journal is corrupt or blocked: dismiss is refused like every other correction, nothing written.
- Two dismissals of the same field and value: the second is a no-op success (idempotent).
- Value equality for "the same value" uses the field's existing equality (`eqStrict`, `eqVelocity`, `eqAmount`).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The dashboard MUST be able to dismiss a pending field suggestion through the existing
  `brainFieldDecision` channel (decision `dismiss`), under the same guards as Accept (`assertBrainReader`, signed in,
  payload validated).
- **FR-002**: A dismissal MUST be written journal-first as its own corrections-journal entry and applied by one
  shared function used by both the live call and replay, like every other correction.
- **FR-003**: After a dismissal the field MUST NOT be pending review and MUST NOT render as fact.
- **FR-004**: The system MUST remember dismissed values per entity field and MUST NOT make a field pending again
  for a dismissed value; a different value MUST still become pending.
- **FR-005**: Dismiss MUST refuse when the shown value no longer matches the stored suggestion (same check as
  Accept) and when the field is not pending.
- **FR-006**: Rebuild MUST reproduce every dismissal, including through later merges, and be idempotent.
- **FR-007**: The audit trail MUST record the decision without the field's value (meeting-derived content stays out
  of logs, constitution IV).
- **FR-008**: The dashboard MUST stop showing "not supported yet" and remove the suggestion from view on success.

### Key Entities

- **Field suggestion**: an entity field (person / account / deal) whose provenance state is `extracted`.
- **Dismissal**: the reviewer's rejection of one value for one entity field; stored in the corrections journal and
  remembered on the field so later extractions of that value stay non-pending.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A reviewer clears a wrong suggestion in one click; it is gone from pending review immediately and after
  reload.
- **SC-002**: Across three consecutive intelligence passes that repeat a dismissed value, that value is suggested
  0 times for the field.
- **SC-003**: A full rebuild after N dismissals leaves the same N fields non-pending (100% convergence), twice in a
  row.
- **SC-004**: No dismissed value appears in any audit or log line.

## Assumptions

- "Dismissed" values are kept per field (not globally per value), so the same value can still be suggested for a
  different person, account or deal.
- Dismissed values stay forever unless a later human pin or edit sets the same value explicitly (a human action
  always wins over a dismissal).
- There is no "undo dismiss" button in this feature; the reviewer can still pin any value by hand.
- Only the dashboard (Mantu Intelligence) offers Dismiss; the overlay's record pages keep their current controls.
- The dismissed value stays stored on the field, marked dismissed, and is neither shown nor pending.

## Clarifications

### Session 2026-11-12

- Q: Should a dismissed suggestion be restorable? → A: No undo. The reviewer can still pin any value by hand.

## Open questions

- A dismissed value stays remembered on its field (and in the journal) after the meeting it came from is retracted;
  only deleting the entity removes it. Acceptable as a human mark, or should retraction also forget dismissals whose
  value only that meeting produced? `[NEEDS CLARIFICATION]`
