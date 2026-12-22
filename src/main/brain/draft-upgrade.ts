/**
 * The model has now read a meeting that only had a keyword draft. The draft's guessed people, accounts and
 * promises are removed first, so they do not live on beside the real ones. Where the user already worked on one
 * of them (a correction, a mark), nothing is removed: the human's work wins over tidiness.
 */
import type { Settings } from '@shared/ipc'
import type { BrainIndex } from '@shared/brain'
import { isDraftRecord } from './ledger-state'
import { listEntities, readAccount, readDeal, readIndex, readPerson, removeMeetingExtraction } from './store'
import { readCorrectionsJournal } from './corrections'
import { readHumanMarks } from './human-marks'
import { retractMeeting } from './retract-meeting'

async function humanTouched(s: Settings, file: string): Promise<boolean> {
  const ids = new Set<string>()
  const readers = { person: readPerson, account: readAccount, deal: readDeal } as const
  for (const kind of ['person', 'account', 'deal'] as const) {
    for (const slug of listEntities(s, kind)) {
      if (readers[kind](s, slug)?.meetings.some((m) => m.file === file)) ids.add(slug)
    }
  }
  const named = (value: unknown): boolean => typeof value === 'string' && ids.has(value)
  if (readCorrectionsJournal(s).some((entry) => Object.values(entry.payload).some(named))) return true
  const marks = await readHumanMarks(s)
  return (
    Object.keys(marks.dealOutcomes).some(named) ||
    Object.values(marks.commitmentStatus).some((m) => named(m.dealSlug) || named(m.personSlug))
  )
}

export async function upgradeDraft(
  s: Settings,
  key: string,
  extractionSlug: string,
  update: (mutate: (idx: BrainIndex) => void) => Promise<void>
): Promise<void> {
  if (!isDraftRecord(readIndex(s).ingested[key])) return
  if (!(await humanTouched(s, key))) {
    await retractMeeting(s, key, { reason: 'reclassify' })
    removeMeetingExtraction(s, extractionSlug)
  }
  // Nothing of the draft is left to mark; if the model's result fails to save, the fallback drafts again.
  await update((idx) => {
    const record = idx.ingested[key]
    if (!record) return
    delete record.sourceDigest
    delete record.sourceRootId
  })
}
