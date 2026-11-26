import { describe, expect, it } from 'vitest'
import type { InterviewerCoaching, RecruitingCandidate } from '../../../src/shared/recruiting-model'
import { coachingHints, evidenceSections, percent, retentionNote, shortDate } from './recruiting'

const cand = (evidence: RecruitingCandidate['evidence']): Pick<RecruitingCandidate, 'evidence'> => ({ evidence })
const ev = (kind: RecruitingCandidate['evidence'][number]['kind'], statement: string, date = '2026-10-01') => ({
  kind,
  statement,
  competency: '',
  quote: `"${statement}"`,
  date
})
const coaching = (over: Partial<InterviewerCoaching> = {}): InterviewerCoaching => ({
  interviews: 4,
  questionsAsked: 12,
  quality: { strong: 4, adequate: 6, weak: 2 },
  talkShareAvg: 0.55,
  talkedTooMuch: 2,
  topicsPerInterview: 2.5,
  unstructured: 1,
  consistency: [],
  ...over
})

describe('evidence sections', () => {
  it('follow a fixed order, drop empty sections, and keep each quote', () => {
    const s = evidenceSections(cand([ev('next_step', 'Send a take-home'), ev('skill', 'Go', '2026-10-08'), ev('skill', 'SQL'), ev('compensation', '70k')]))
    expect(s.map((x) => x.kind)).toEqual(['skill', 'compensation', 'next_step'])
    expect(s[0].items.map((i) => i.statement)).toEqual(['SQL', 'Go'])
    expect(s[0].items[0].quote).toBe('"SQL"')
    expect(evidenceSections(cand([]))).toEqual([])
  })
})

describe('formatting', () => {
  it('percent, dates and the retention note', () => {
    expect(percent(0.456)).toBe('46%')
    expect(percent(undefined)).toBe('')
    expect(shortDate('2026-10-01')).toBe('1 Oct 2026')
    expect(shortDate('')).toBe('Undated')
    expect(retentionNote('2027-10-01')).toBe('Deleted automatically after 1 Oct 2027.')
    expect(retentionNote(undefined)).toBe('')
  })
})

describe('interviewer coaching hints (about the user, never about a candidate)', () => {
  it('flags talk balance, weak questions and single-topic interviews, from the counts', () => {
    const texts = coachingHints(coaching()).map((h) => h.text)
    expect(texts[0]).toContain('more than half of the time in 2 of 4 interviews (55% on average)')
    expect(texts[1]).toContain('2 of 12 questions were weak')
    expect(texts[2]).toContain('1 interview stayed on one topic')
  })
  it('says what went well when nothing is wrong', () => {
    const hints = coachingHints(coaching({ talkShareAvg: 0.35, talkedTooMuch: 0, quality: { strong: 3, adequate: 3, weak: 0 }, unstructured: 0 }))
    expect(hints.every((h) => h.tone === 'good')).toBe(true)
  })
  it('names the topics some candidates were not asked about, and nothing else', () => {
    const hints = coachingHints(
      coaching({ consistency: [{ role: 'Data engineer', candidates: 3, shared: ['sql'], uneven: [{ topic: 'ownership', askedOf: 1, of: 3 }] }] })
    )
    const last = hints[hints.length - 1]
    expect(last.tone).toBe('watch')
    expect(last.text).toContain('Data engineer: not every candidate was asked about ownership (1 of 3)')
  })
  it('has nothing to say before any interview', () => {
    expect(coachingHints(coaching({ interviews: 0 }))).toEqual([])
  })
  it('never ranks or scores a person', () => {
    const all = coachingHints(coaching()).map((h) => h.text).join(' ')
    expect(all).not.toMatch(/rank|score|best candidate|worst/i)
  })
})
