/** Stores the keyword fallback's result as a draft: visible, marked unconfirmed, and never counted as done. */
import { basename } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { BrainIndex, MeetingExtraction } from '@shared/brain'
import { mainLog } from '../logger'
import { ingestExtraction, updateIndex } from './ingest'
import { extractionSlug } from './inputs'
import { asKeywordDraft, draftRecord, isDraftRecord, type LedgerRecord } from './ledger-state'
import { upgradeDraft } from './draft-upgrade'
import { loadMeetingExtraction, withEntityLock } from './store'
import { publishIndexes } from './publish'

export async function storeKeywordDraft(
  s: Settings,
  draft: {
    file: string
    text: string
    existing: LedgerRecord | undefined
    source: { sourceVersion?: string; sourceDigest: string; sourceRootId: string }
    extract: () => MeetingExtraction
  }
): Promise<{ ok: boolean; applied: boolean; reason?: string }> {
  const { file, text, existing, source } = draft
  const key = basename(file)
  const slug = extractionSlug(key)
  const update = (mutate: (idx: BrainIndex) => void): Promise<void> => updateIndex(s, mutate)
  const mark = (): Promise<void> =>
    update((idx) => {
      idx.ingested[key] = draftRecord(idx.ingested[key], source)
      idx.backfillRequested = true
      idx.revision += 1
    })
  if (isDraftRecord(existing)) {
    if (existing!.sourceDigest === source.sourceDigest) return { ok: true, applied: false, reason: 'already-drafted' }
    await upgradeDraft(s, key, slug, update) // the text changed: the old draft goes before the new one
  }
  const prior = await loadMeetingExtraction(s, slug)
  if (prior && !isDraftRecord(existing)) {
    // A model's facts are already there: a keyword guess is not laid over them. Read from older text they are
    // unconfirmed; read from this text, the normal retry repairs the merge without a model call.
    if (prior.sourceDigest !== source.sourceDigest) await mark()
    return { ok: false, applied: false, reason: 'model-facts-kept' }
  }
  const extraction = asKeywordDraft(draft.extract())
  await withEntityLock(async () => {
    // Marked before the merge, so a quit in between can never leave guessed facts that look confirmed.
    await mark()
    await ingestExtraction(
      s,
      extraction,
      text,
      file,
      text,
      source.sourceVersion,
      undefined,
      undefined,
      source.sourceDigest,
      source.sourceRootId
    )
    await publishIndexes(s).catch((err) => {
      mainLog.warn('[brain] deterministic publishIndexes failed:', err instanceof Error ? err.message : err)
    })
  })
  if (!(await loadMeetingExtraction(s, slug))) return { ok: false, applied: false, reason: 'retention-skipped' }
  return { ok: true, applied: true }
}
