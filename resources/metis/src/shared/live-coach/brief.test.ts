import { describe, expect, it } from 'vitest'
import {
  BRIEF_MAX_QUESTIONS,
  BriefInProgressReplySchema,
  BriefResultSchema,
  composeBrief,
  newsFromItems,
  type BriefFact,
  type BriefInput
} from './brief'

const NOW = 1_700_000_000_000
const fact = (text: string, source = 'Acme kickoff', date: string | null = '2026-11-10'): BriefFact => ({
  text,
  source,
  date
})

function input(overrides: Partial<BriefInput> = {}): BriefInput {
  return {
    meetingKey: '1700000600000',
    company: 'Acme Corp',
    lastMeeting: fact('Acme kickoff'),
    commitments: [
      { by: 'you', fact: fact('Send the pricing proposal') },
      { by: 'them', fact: fact('Send the security questionnaire') }
    ],
    people: [{ name: 'Dana Reyes', role: 'VP Operations' }],
    objections: [fact('Worried the rollout will slow the support team')],
    ...overrides
  }
}

describe('composeBrief', () => {
  it('carries the meeting, the company and the time it was built', () => {
    const brief = composeBrief(input(), NOW)
    expect(brief.meetingKey).toBe('1700000600000')
    expect(brief.company).toBe('Acme Corp')
    expect(brief.refreshedAtMs).toBe(NOW)
    expect(brief.lastMeeting).toEqual(fact('Acme kickoff'))
    expect(brief.people).toEqual([{ name: 'Dana Reyes', role: 'VP Operations' }])
    expect(brief.competitors).toEqual([])
    expect(brief.news).toEqual([])
    expect(brief.crm).toEqual([])
  })

  it('drops every fact that has no source', () => {
    const brief = composeBrief(
      input({
        lastMeeting: fact('Orphan meeting', '  '),
        commitments: [
          { by: 'you', fact: fact('Kept', 'Acme kickoff') },
          { by: 'them', fact: fact('Lost', '') }
        ],
        objections: [fact('No source either', '')]
      }),
      NOW
    )
    expect(brief.lastMeeting).toBeNull()
    expect(brief.commitments.map((c) => c.fact.text)).toEqual(['Kept'])
    expect(brief.objections).toEqual([])
    for (const f of [...brief.commitments.map((c) => c.fact), ...brief.objections])
      expect(f.source.length).toBeGreaterThan(0)
  })

  it('asks at most five questions, each with a [meeting, date] citation', () => {
    const many = Array.from({ length: 5 }, (_, n) => ({
      by: n % 2 === 0 ? ('you' as const) : ('them' as const),
      fact: fact(`Promise number ${n}`, `Call ${n}`, `2026-11-0${n + 1}`)
    }))
    const brief = composeBrief(input({ commitments: many }), NOW)
    expect(brief.questions.length).toBeGreaterThan(0)
    expect(brief.questions.length).toBeLessThanOrEqual(BRIEF_MAX_QUESTIONS)
    for (const q of brief.questions) expect(q).toMatch(/\[[^\]]+, (\d{4}-\d{2}-\d{2}|undated)\]$/)
    expect(brief.questions[0]).toContain('[Call 0, 2026-11-01]')
  })

  it('cites an undated fact as undated', () => {
    const brief = composeBrief(input({ commitments: [{ by: 'them', fact: fact('Send it', 'Call', null) }] }), NOW)
    expect(brief.questions.some((q) => q.endsWith('[Call, undated]'))).toBe(true)
  })

  it('puts what you promised first, then what they promised, then the concerns', () => {
    const brief = composeBrief(input(), NOW)
    expect(brief.questions).toHaveLength(3)
    expect(brief.questions[0]).toContain('Send the pricing proposal')
    expect(brief.questions[1]).toContain('Send the security questionnaire')
    expect(brief.questions[2]).toContain('Worried the rollout')
  })

  it('keeps long text to one line', () => {
    const brief = composeBrief(input({ objections: [fact(`${'slow '.repeat(80)}\nend`)] }), NOW)
    expect(brief.objections).toHaveLength(1)
    expect(brief.objections[0]?.text).not.toMatch(/\n/)
    expect(brief.objections[0]?.text.length).toBeLessThanOrEqual(160)
  })

  it('keeps a promise by another named person as a fact that asks no question', () => {
    const brief = composeBrief(input({ commitments: [{ by: 'other', fact: fact('Lee Chen: Send the audit') }] }), NOW)
    expect(brief.commitments).toEqual([{ by: 'other', fact: fact('Lee Chen: Send the audit') }])
    expect(brief.questions.some((q) => q.includes('Send the audit'))).toBe(false)
    expect(BriefResultSchema.safeParse({ kind: 'ready', brief }).success).toBe(true)
  })

  it('is valid for the schema the preload checks, even with a very long meeting title', () => {
    const brief = composeBrief(input({ lastMeeting: fact('x', 'T'.repeat(500)) }), NOW)
    expect(BriefResultSchema.safeParse({ kind: 'ready', brief }).success).toBe(true)
  })

  it('keeps fetched headlines and does not turn them into questions', () => {
    const headline = fact('Acme opens Lyon office', 'Reuters', '2026-11-12')
    const brief = composeBrief(input({ news: [headline, fact('No source', '')] }), NOW)
    expect(brief.news).toEqual([headline])
    expect(brief.competitors).toEqual([])
    expect(brief.crm).toEqual([])
    expect(brief.questions.some((q) => q.includes('Lyon'))).toBe(false)
    expect(BriefResultSchema.safeParse({ kind: 'ready', brief }).success).toBe(true)
  })

  it('caps headlines and drops a repeat', () => {
    const many = Array.from({ length: 8 }, (_, n) => fact(`Headline ${n}`, 'Reuters', '2026-11-12'))
    const brief = composeBrief(input({ news: [many[0]!, ...many] }), NOW)
    expect(brief.news).toHaveLength(6)
    expect(brief.news.map((n) => n.text)).toEqual(['Headline 0', 'Headline 1', 'Headline 2', 'Headline 3', 'Headline 4', 'Headline 5'])
  })
})

describe('newsFromItems', () => {
  it('copies titles from the sources that already fetch, and drops slots', () => {
    const facts = newsFromItems([
      { sourceId: 'company-newsroom', title: 'Microsoft opens Paris hub', sourceName: 'Microsoft newsroom', date: '2026-11-23' },
      { sourceId: 'sec-edgar', title: 'Current report (8-K): Results', sourceName: 'SEC EDGAR', date: '2026-11-10' },
      { sourceId: 'gdelt-news', title: 'Acme opens Lyon office', sourceName: 'Reuters', date: '2026-11-12' },
      { sourceId: 'publisher-feeds', title: 'Acme shares jump', sourceName: 'Financial Times', date: '2026-11-23' },
      { sourceId: 'wikipedia', title: 'Acme: American manufacturer', sourceName: 'Wikipedia', date: '2026-11-25' },
      { sourceId: 'companies-house', title: 'Invented filing', sourceName: 'Companies House', date: '2026-11-01' },
      { sourceId: 'exchange-announcements', title: 'Invented notice', sourceName: 'Exchange', date: '2026-11-01' },
      { sourceId: 'crunchbase', title: 'Invented round', sourceName: 'Crunchbase', date: '2026-11-01' },
      { sourceId: 'pitchbook', title: 'Invented metric', sourceName: 'PitchBook', date: '2026-11-01' }
    ])
    expect(facts.map((f) => f.text)).toEqual([
      'Microsoft opens Paris hub',
      'Current report (8-K): Results',
      'Acme opens Lyon office',
      'Acme shares jump',
      'Acme: American manufacturer'
    ])
    expect(facts.map((f) => f.source)).toEqual(['Microsoft newsroom', 'SEC EDGAR', 'Reuters', 'Financial Times', 'Wikipedia'])
  })
})

describe('BriefResultSchema', () => {
  it('refuses a fact without a source and any extra field', () => {
    const brief = composeBrief(input(), NOW)
    expect(BriefResultSchema.safeParse({ kind: 'ready', brief }).success).toBe(true)
    const bad = { ...brief, objections: [{ text: 'x', source: '', date: null }] }
    expect(BriefResultSchema.safeParse({ kind: 'ready', brief: bad }).success).toBe(false)
    expect(BriefResultSchema.safeParse({ kind: 'ready', brief: { ...brief, extra: 1 } }).success).toBe(false)
    expect(BriefResultSchema.safeParse({ kind: 'empty' }).success).toBe(true)
    expect(BriefResultSchema.safeParse({ kind: 'empty', title: 'Sync', startMs: 1, company: 'Acme' }).success).toBe(true)
    expect(BriefResultSchema.safeParse({ kind: 'empty', attendees: ['a@b.example'] }).success).toBe(false)
    expect(BriefResultSchema.safeParse({ kind: 'unavailable' }).success).toBe(true)
    expect(BriefResultSchema.safeParse({ kind: 'maybe' }).success).toBe(false)
  })
})

describe('BriefInProgressReplySchema', () => {
  it('accepts a yes or no with an optional calendar end, and rejects a bad end', () => {
    const endMs = 1_700_000_600_000
    expect(BriefInProgressReplySchema.safeParse({ inProgress: true, plannedEndMs: endMs }).success).toBe(true)
    expect(BriefInProgressReplySchema.safeParse({ inProgress: false, plannedEndMs: null }).success).toBe(true)
    expect(BriefInProgressReplySchema.safeParse({ inProgress: true }).success).toBe(true)
    expect(BriefInProgressReplySchema.safeParse({ inProgress: true, plannedEndMs: 'soon' }).success).toBe(false)
    expect(BriefInProgressReplySchema.safeParse({ inProgress: true, extra: 1 }).success).toBe(false)
  })
})
