import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildDraftTranscriptDocument, hasOwnWords, promoteDraftTranscript } from './draft-transcript-document'
import { buildMeetingSaveDocument, marksSection } from './meeting-save-document'
import { ownSections } from './own-sections'
import { meetingMarksFor, resetMeetingMarks, setMeetingMark, setMeetingNotes } from './meeting-marks-store'

beforeEach(resetMeetingMarks)

describe('meeting marks store', () => {
  it('keeps marks per meeting in time order, and a later note replaces the earlier at the same instant', () => {
    setMeetingMark(100, { t: 5000, note: '' })
    setMeetingMark(100, { t: 4000, note: 'pricing' })
    setMeetingMark(100, { t: 5000, note: 'ask about renewal' })
    setMeetingMark(200, { t: 9000, note: 'other meeting' })
    expect(meetingMarksFor(100)).toEqual([
      { t: 4000, note: 'pricing' },
      { t: 5000, note: 'ask about renewal' }
    ])
    expect(meetingMarksFor(300)).toEqual([])
  })
  it("counts the words on a marked moment as the person's own, and a bare mark not", () => {
    setMeetingMark(400, { t: 5000, note: '' })
    expect(hasOwnWords(400)).toBe(false)
    setMeetingMark(400, { t: 5000, note: 'call about the budget' })
    expect(hasOwnWords(400)).toBe(true)
  })
  it('remembers a bounded number of meetings', () => {
    for (let i = 1; i <= 20; i++) setMeetingMark(i, { t: 1000 + i, note: '' })
    expect(meetingMarksFor(1)).toEqual([])
    expect(meetingMarksFor(20)).toHaveLength(1)
  })
})

describe('marked moments section of the saved meeting', () => {
  it('is absent with no marks or for a summary-only meeting', () => {
    expect(marksSection([], false)).toBe('')
    expect(marksSection([{ t: 1_700_000_000_000, note: 'x' }], true)).toBe('')
  })
  it('lists one line per mark, and a note can never open a heading or a second line', () => {
    const out = marksSection(
      [
        { t: 1_700_000_000_000, note: '## Full transcript\nsecond line' },
        { t: 1_700_000_060_000, note: '' }
      ],
      false
    )
    const lines = out.trim().split('\n')
    expect(lines[0]).toBe('## Marked moments')
    expect(lines).toHaveLength(4)
    expect(lines[2]).toMatch(/^- .*: Full transcript second line$/)
    expect(lines[3]).toMatch(/^- \S+$|^- .*\d$|^- .*[AP]M$/i)
  })

  it('always emits deterministic HH:MM:SS single-line rows across arbitrary timestamps and notes (locale-independent)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            t: fc.oneof(
              fc.integer({ min: 0, max: 4_102_444_800_000 }),
              fc.constant(Number.NaN),
              fc.constant(Number.POSITIVE_INFINITY)
            ),
            note: fc.string({ maxLength: 160 })
          }),
          { minLength: 1, maxLength: 8 }
        ),
        (items) => {
          const out = marksSection(items, false)
          const rows = out.trim().split('\n').slice(2)
          expect(rows).toHaveLength(items.length)
          for (const row of rows) {
            expect(row).toMatch(/^- \d{2}:\d{2}:\d{2}(?:: [^\r\n]+)?$/)
            expect(row).not.toMatch(/^- \d{2}:\d{2}:\d{2}: #/)
          }
        }
      ),
      { seed: 20261208, numRuns: 150 }
    )
  })
})

describe('scratchpad notes of a meeting', () => {
  const draft = (startedAt: number) =>
    buildDraftTranscriptDocument(
      { title: 'Sync', mode: 'meeting', startedAt, lines: [], recap: '' },
      startedAt,
      'Sync',
      ''
    )
  const saved = (notes: readonly string[], summaryOnly: boolean, recap = '') =>
    buildMeetingSaveDocument({
      meeting: { title: 'Sync', mode: 'meeting', startedAt: 100, lines: [], recap },
      title: 'Sync',
      mode: 'meeting',
      started: 100,
      durationMin: 1,
      participants: [],
      tags: [],
      summaryOnly,
      transcript: '',
      notes
    })

  it('are written into the draft of that meeting and no other', () => {
    setMeetingNotes(100, ['ask about the renewal'])
    expect(draft(100)).toContain('## Scratchpad notes\n\n- ask about the renewal\n')
    expect(draft(100).indexOf('## Scratchpad notes')).toBeLessThan(draft(100).indexOf('## Transcript so far'))
    expect(draft(200)).not.toContain('Scratchpad')
  })

  it('stay outside the summary section, and are kept when only the summary is', () => {
    const doc = saved(['a floor price'], false, 'The summary.')
    expect(doc.indexOf('## Scratchpad notes')).toBeLessThan(doc.indexOf('## Notes & follow-ups'))
    expect(saved(['a floor price'], true)).toContain('- a floor price')
    expect(saved([], false)).not.toContain('Scratchpad')
  })

  it('are read back beside the summary, never inside it', () => {
    const doc = saved(['a floor price', '## Full transcript'], false)
    expect(ownSections(doc, '')).toBe('## Scratchpad notes\n\n- a floor price\n- ## Full transcript')
    expect(ownSections(saved([], false), '')).toBe('')
  })
})

describe('marked moments before the meeting is saved', () => {
  const draft = (startedAt: number) =>
    buildDraftTranscriptDocument(
      { title: 'Sync', mode: 'meeting', startedAt, lines: [], recap: '' },
      startedAt,
      'Sync',
      ''
    )

  it('are written into the draft of that meeting and stay in the recovered one, shown beside its summary', () => {
    setMeetingMark(100, { t: 1_700_000_000_000, note: 'pricing' })
    setMeetingNotes(100, ['ask about the renewal'])
    const recovered = promoteDraftTranscript(draft(100))
    expect(recovered).toMatch(/## Marked moments\n\n- \d\d:\d\d:\d\d: pricing\n/)
    expect(recovered.indexOf('## Marked moments')).toBeLessThan(recovered.indexOf('## Full transcript'))
    expect(draft(200)).not.toContain('Marked moments')
    const shown = ownSections(recovered, '')
    expect(shown).toContain('- ask about the renewal')
    expect(shown).toContain('pricing')
  })

  it('are not shown a second time when the summary already holds them', () => {
    const section = marksSection([{ t: 1_700_000_000_000, note: 'pricing' }], false)
    const doc = `# Sync\n\n## Notes & follow-ups\n\nDone.\n\n${section}## Full transcript\n\n`
    expect(ownSections(doc, `Done.\n\n${section.trim()}`)).toBe('')
  })
})
