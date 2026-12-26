import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { cloudLine } from './__fixtures__/live-journal-fixtures'
import { localLine } from './__fixtures__/local-journal-fixtures'
import { buildDraftTranscriptDocument } from './draft-transcript-document'
import { lineIdentityKey, type JournalRecord } from './journal-reader'
import { planPlainTail } from './journal-plain-merge'
import { formatTranscript } from './transcript-format'

const STARTED_AT = Date.parse('2026-10-21T15:00:00.000Z')
const local = (from: number, to: number): TranscriptLine[] =>
  Array.from({ length: to - from + 1 }, (_, i) => localLine(STARTED_AT, from + i))
const records = (lines: TranscriptLine[], firstRevision = 1): JournalRecord[] =>
  lines.map((line, i) => ({ revision: firstRevision + i, identityKey: lineIdentityKey(line), line }))
const draft = (lines: TranscriptLine[]): string =>
  buildDraftTranscriptDocument(
    { title: 'Planning', mode: 'meeting', startedAt: STARTED_AT, lines, recap: '' } as never,
    STARTED_AT,
    'Planning',
    formatTranscript(lines)
  )

const transcriptOf = (text: string): string => text.slice(text.indexOf('## Transcript so far'))

describe('planPlainTail', () => {
  it('appends the records after the anchor to the end of the transcript, in order', () => {
    const plan = planPlainTail(draft(local(1, 3)), records(local(1, 6)))
    expect(plan.status).toBe('merge')
    if (plan.status !== 'merge') return
    expect(plan.added).toBe(3)
    expect(transcriptOf(plan.text)).toBe(transcriptOf(draft(local(1, 6))))
    expect(plan.text.startsWith(draft(local(1, 3)).slice(0, draft(local(1, 3)).indexOf('## Transcript so far')))).toBe(
      true
    )
    expect(plan.lines).toHaveLength(6)
  })

  it('keeps a speaker name from the draft and ignores the label when matching the anchor', () => {
    const renamed = local(1, 3)
    renamed[2] = { ...renamed[2], name: 'Alice' }
    const plan = planPlainTail(draft(renamed), records(local(1, 5)))
    expect(plan.status === 'merge' && transcriptOf(plan.text)).toBe(transcriptOf(draft([...renamed, ...local(4, 5)])))
  })

  it('matches an anchor whose text had a line break, in a draft written before or after they were removed', () => {
    const lines = local(1, 5)
    lines[2] = { ...lines[2], text: 'first part\nsecond part' }
    const written = draft(lines.slice(0, 3))
    for (const stored of [written, written.replace('first part second part', 'first part\nsecond part')]) {
      const plan = planPlainTail(stored, records(lines))
      expect(plan.status === 'merge' && plan.added).toBe(2)
    }
  })

  it('has nothing to add when the draft already ends at the newest record', () => {
    expect(planPlainTail(draft(local(1, 3)), records(local(1, 3)))).toEqual({ status: 'nothing-to-add' })
  })

  it('is unmergeable when the last draft line matches no record', () => {
    expect(planPlainTail(draft(local(1, 5)), records(local(1, 3)))).toEqual({ status: 'unmergeable' })
    expect(planPlainTail(draft([localLine(STARTED_AT, 9, 'other words')]), records(local(1, 3)))).toEqual({
      status: 'unmergeable'
    })
  })

  it('is unmergeable when a cloud record would land in the plain draft', () => {
    const journal = records([...local(1, 2), cloudLine(STARTED_AT, 3)])
    expect(planPlainTail(draft(local(1, 2)), journal)).toEqual({ status: 'unmergeable' })
  })

  it('anchors on the highest revision when the same line was said twice', () => {
    const twice = [localLine(STARTED_AT, 1), localLine(STARTED_AT, 1), localLine(STARTED_AT, 2)]
    const plan = planPlainTail(draft([localLine(STARTED_AT, 1)]), records(twice))
    expect(plan.status === 'merge' && plan.added).toBe(1)
  })

  it('a record without a plain draft transcript is unmergeable', () => {
    expect(planPlainTail('not a draft', records(local(1, 2)))).toEqual({ status: 'unmergeable' })
  })

  it('keeps a language switch marker between the anchor and the tail', () => {
    const lines = [
      { ...localLine(STARTED_AT, 1), lang: 'English' },
      { ...localLine(STARTED_AT, 2), lang: 'Spanish' }
    ]
    const plan = planPlainTail(draft(lines.slice(0, 1)), records(lines))
    expect(plan.status === 'merge' && transcriptOf(plan.text)).toBe(transcriptOf(draft(lines)))
  })
})
