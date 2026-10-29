import type { CorrectionEntry } from '@shared/brain'
import { isErasureFenced } from '../memory-partition/erasure-fence'

/**
 * G82 no-resurrection: a OneDrive conflict copy of the correction journal that synced back after the owner erased their
 * data still holds the corrections they made before. Each entry carries the time it was made, so an entry made before
 * the erasure is dropped and one made after it is kept. An entry with no readable time is kept (it cannot be shown to
 * predate the erasure).
 */
export function unerasedEntries(entries: CorrectionEntry[]): CorrectionEntry[] {
  return entries.filter((entry) => !isErasureFenced(Date.parse(entry.at)))
}

/**
 * BRAIN-S1: a journal entry whose content came from a deleted meeting is replaced by `{ seq, at, kind: 'retracted' }`.
 * It is a kind CorrectionEntrySchema does not know, so parseJournalFile carries it through every rewrite like any
 * other forward-compat entry, and replay ignores it. The kind is named here, beside the other journal fence, so
 * corrections.ts can recognise it without importing the retraction module.
 */
export const RETRACTED_KIND = 'retracted'
export const isRetractedTombstone = (item: unknown): boolean =>
  !!item && typeof item === 'object' && (item as { kind?: unknown }).kind === RETRACTED_KIND
