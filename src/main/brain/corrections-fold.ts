import type { ProvenantField } from '@shared/brain'
import type { DismissFp } from './field-dismiss-fp'
import { migrateDismissed, settleDismissals } from './field-dismiss-settle'
import { outranks, pushSuperseded } from './entity-values'

/**
 * Fold one provenant field at merge time — the deterministic winner between the two sides' candidates
 * (reviewer IMPORTANT 2: without this, a source-only field like from.role='CFO' silently vanished into
 * the snapshot). Precedence, in order:
 *   1. A side with no candidate loses to a side with one (source-only fields survive the merge).
 *   2. pinned/edited beats extracted/verified — a human's judgement beats the machine's.
 *   3. BOTH pinned/edited → `into` wins: the human chose the merge direction, so the surviving
 *      entity's own pin is the one they kept.
 *   4. Otherwise (both machine): the existing `outranks` total order (confidence tier, date,
 *      source_file) — the same winner a rebuild's per-meeting mergeProvenant would elect, which is
 *      what keeps rebuild + replay convergent with a live merge.
 * The loser's value (when different) and both sides' superseded histories fold into the winner's
 * `superseded` via pushSuperseded — the existing dedupe/cap/sort semantics, unchanged.
 */
export function foldProvenant<T>(
  fromField: ProvenantField<T> | undefined,
  intoField: ProvenantField<T> | undefined,
  valuesEqual: (a: T, b: T) => boolean,
  fp?: DismissFp
): ProvenantField<T> | undefined {
  if (!fromField) return intoField
  if (!intoField) return fromField
  const humanFrom = fromField.state === 'pinned' || fromField.state === 'edited'
  const humanInto = intoField.state === 'pinned' || intoField.state === 'edited'
  const intoWins = humanFrom === humanInto ? (humanInto ? true : !outranks(fromField, intoField)) : humanInto
  const winner = intoWins ? intoField : fromField
  const loser = intoWins ? fromField : intoField
  let superseded = winner.superseded
  for (const e of loser.superseded) superseded = pushSuperseded(superseded, e, winner.value, valuesEqual)
  if (!valuesEqual(loser.value, winner.value)) {
    superseded = pushSuperseded(
      superseded,
      { value: loser.value, date: loser.date, source_file: loser.source_file, confidence: loser.confidence },
      winner.value,
      valuesEqual
    )
  }
  // Feature 001: a value either side's reviewer dismissed stays dismissed on the survivor, and the survivor's
  // dismissal state is derived again from the folded sightings.
  const folded = { ...winner, superseded }
  if (!fp || !(winner.dismissed || loser.dismissed)) return folded
  const both = migrateDismissed([...(winner.dismissed ?? []), ...(loser.dismissed ?? [])], fp)
  return settleDismissals({ ...folded, ...(both ? { dismissed: both } : {}) }, fp)
}
