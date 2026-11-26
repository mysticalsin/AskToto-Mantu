import { describe, expect, it } from 'vitest'
import { MeetingExtractionSchema } from './brain'
import { applyRetentionFilter } from './brain-retention-filter'
import { DEFAULT_BRAIN_RETENTION_POLICY } from './brain-retention-policy'
import { interviewerTalkShare, type RecruitingExtraction } from './brain-recruiting'
import { aggregateRecruiting, retentionExpired, type RecruitingSource } from './recruiting-aggregate'
import { isRecruitingExtraction, isSalesReadable } from './call-type-visibility'
import { buildMarsWeek } from './mars'

const policy = DEFAULT_BRAIN_RETENTION_POLICY

describe('recruiting extraction slice', () => {
  it('is optional, additive and lenient: a malformed slice is dropped, not fatal', () => {
    expect(MeetingExtractionSchema.parse({}).recruiting).toBeUndefined()
    const bad = MeetingExtractionSchema.parse({ recruiting: { candidate: 42, evidence: 'x' } })
    expect(bad.recruiting).toBeUndefined()
    const ok = MeetingExtractionSchema.parse({
      recruiting: {
        candidate: 'Sam',
        role: 'Data engineer',
        evidence: [{ kind: 'skill', statement: 'SQL', quote: 'I live in SQL' }]
      }
    })
    expect(ok.recruiting?.evidence[0]).toMatchObject({ kind: 'skill', competency: '' })
    expect(ok.recruiting?.questions).toEqual([])
  })

  it('measures the interviewer talk share from the saved transcript lines, by words', () => {
    const t = [
      '**[00:00:01] You:** one two three four',
      '**[00:00:09] Them (Sam):** one two three four five six',
      '**[00:00:20] You (Tony):** seven eight'
    ].join('\n\n')
    expect(interviewerTalkShare(t)).toBe(0.5)
    expect(interviewerTalkShare('no labelled lines')).toBeUndefined()
  })
})

describe('recruiting evidence goes through the retention filter', () => {
  const interview = [
    'Candidate: I have eight years of Kubernetes and Go experience.',
    'Candidate: I am 52 years old, so I know I am older than your usual hires.',
    'Interviewer: How do you design for failure?',
    'Interviewer: Are you planning to have children soon?',
    'Candidate: Around 70k euros, and I can start on the first of March.'
  ].join('\n')
  const rec: RecruitingExtraction = {
    candidate: 'Sam',
    role: 'Platform engineer',
    evidence: [
      {
        kind: 'skill',
        statement: 'Eight years of Kubernetes and Go',
        competency: 'kubernetes',
        quote: 'eight years of Kubernetes and Go experience'
      },
      { kind: 'experience', statement: 'Is 52', competency: '', quote: 'I am 52 years old' },
      {
        kind: 'compensation',
        statement: 'About 70k, starts March',
        competency: '',
        quote: 'Around 70k euros, and I can start on the first of March'
      },
      { kind: 'motivation', statement: 'Wants to grow', competency: '', quote: 'a line the candidate never said' }
    ],
    questions: [
      {
        question: 'How do you design for failure?',
        topic: 'resilience',
        quality: 'strong',
        answer_quality: 'adequate',
        quote: 'How do you design for failure?'
      },
      {
        question: 'Are you planning to have children soon?',
        topic: 'family plans',
        quality: 'weak',
        answer_quality: 'unclear',
        quote: 'Are you planning to have children soon?'
      }
    ]
  }

  it('keeps job-relevant, quoted evidence; drops protected characteristics, unquoted items and bad questions', () => {
    const x = MeetingExtractionSchema.parse({ recruiting: rec })
    const { extraction, report } = applyRetentionFilter(x, interview, 'recruiting', policy)
    expect(extraction.recruiting?.evidence.map((e) => e.kind)).toEqual(['skill', 'compensation'])
    expect(extraction.recruiting?.questions.map((q) => q.topic)).toEqual(['resilience'])
    expect(report.categories.age).toBe(1)
    expect(report.evidenceUnverifiable).toBe(1)
  })

  it('never keeps the recruiting slice on a sales, delivery or internal route', () => {
    const x = MeetingExtractionSchema.parse({ recruiting: rec })
    for (const route of ['sales', 'delivery', 'internal'] as const)
      expect(applyRetentionFilter(x, interview, route, policy).extraction.recruiting).toBeUndefined()
  })
})

const src = (over: Partial<RecruitingSource> & { rec?: Partial<RecruitingExtraction> }): RecruitingSource => ({
  source_file: over.source_file ?? 'a.md',
  date: over.date ?? '2026-10-01',
  call_type: over.call_type ?? { category: 'recruiting', subtype: 'screening' },
  retain_until: over.retain_until ?? '2027-10-01',
  recruiting: { candidate: 'Sam Lee', role: 'Data engineer', evidence: [], questions: [], ...over.rec }
})
const q = (topic: string, quality: 'strong' | 'adequate' | 'weak' = 'adequate') => ({
  question: `Q about ${topic}`,
  topic,
  quality,
  answer_quality: 'adequate' as const,
  quote: `Q about ${topic}`
})

describe('recruiting aggregation', () => {
  it('groups interviews of one candidate and role; lists roles with their candidates; no ranking', () => {
    const m = aggregateRecruiting(
      [
        src({
          source_file: 'a.md',
          date: '2026-10-01',
          rec: { evidence: [{ kind: 'skill', statement: 'SQL', competency: 'sql', quote: 'I know SQL' }] }
        }),
        src({
          source_file: 'b.md',
          date: '2026-10-08',
          call_type: { category: 'recruiting', subtype: 'final_interview' },
          rec: { candidate: 'sam lee' }
        }),
        src({ source_file: 'c.md', rec: { candidate: 'Ana Costa', role: 'Designer' } })
      ],
      '2026-10-20'
    )
    expect(m.candidates.map((c) => c.name)).toEqual(['Ana Costa', 'Sam Lee'])
    const sam = m.candidates.find((c) => c.name === 'Sam Lee')!
    expect(sam.interviews.map((i) => [i.file, i.stage])).toEqual([
      ['a.md', 'screening'],
      ['b.md', 'final_interview']
    ])
    expect(sam.evidence).toEqual([
      { kind: 'skill', statement: 'SQL', competency: 'sql', quote: 'I know SQL', date: '2026-10-01' }
    ])
    expect(m.roles.map((r) => [r.role, r.candidateIds.length])).toEqual([
      ['Data engineer', 1],
      ['Designer', 1]
    ])
    expect(m.meetings).toBe(3)
    expect(JSON.stringify(m)).not.toMatch(/score|rank/i)
  })

  it('hides expired items now and counts them; S4 deletes them', () => {
    expect(retentionExpired('2026-10-19', '2026-10-20')).toBe(true)
    expect(retentionExpired('2026-10-20', '2026-10-20')).toBe(false)
    expect(retentionExpired(undefined, '2026-10-20')).toBe(false)
    const m = aggregateRecruiting(
      [src({ retain_until: '2026-01-01' }), src({ source_file: 'live.md', rec: { candidate: 'Kim' } })],
      '2026-10-20'
    )
    expect(m.candidates.map((c) => c.name)).toEqual(['Kim'])
    expect(m.expired).toBe(1)
  })

  it('only recruiting extractions with a recruiting slice count', () => {
    const sales: RecruitingSource = {
      source_file: 's.md',
      date: '2026-10-01',
      call_type: { category: 'sales' },
      recruiting: { candidate: 'X', role: 'Y', evidence: [], questions: [] }
    }
    expect(
      aggregateRecruiting(
        [sales, { source_file: 'n.md', date: '', call_type: { category: 'recruiting' } }],
        '2026-10-20'
      ).candidates
    ).toEqual([])
  })

  it('interviewer coaching: quality, talk balance, structure and consistency across candidates', () => {
    const m = aggregateRecruiting(
      [
        src({
          source_file: '1.md',
          rec: {
            candidate: 'A',
            questions: [q('sql', 'strong'), q('ownership', 'weak'), q('design')],
            interviewer_talk_share: 0.3
          }
        }),
        src({
          source_file: '2.md',
          rec: { candidate: 'B', questions: [q('sql'), q('sql'), q('sql')], interviewer_talk_share: 0.7 }
        }),
        src({ source_file: '3.md', rec: { candidate: 'C', role: 'Designer', questions: [q('craft')] } })
      ],
      '2026-10-20'
    )
    const c = m.coaching
    expect(c.interviews).toBe(3)
    expect(c.questionsAsked).toBe(7)
    expect(c.quality).toEqual({ strong: 1, adequate: 5, weak: 1 })
    expect(c.talkShareAvg).toBe(0.5)
    expect(c.talkedTooMuch).toBe(1)
    expect(c.unstructured).toBe(1)
    expect(c.consistency).toEqual([
      {
        role: 'Data engineer',
        candidates: 2,
        shared: ['sql'],
        uneven: [
          { topic: 'design', askedOf: 1, of: 2 },
          { topic: 'ownership', askedOf: 1, of: 2 }
        ]
      }
    ])
  })
})

describe('recruiting never reaches sales readers', () => {
  const rec = { call_type: { category: 'recruiting' } }
  it('the shared predicate', () => {
    expect(isRecruitingExtraction(rec)).toBe(true)
    expect(isSalesReadable(rec)).toBe(false)
    expect(isSalesReadable({ call_type: { category: 'sales' } })).toBe(true)
    expect(isSalesReadable({})).toBe(true)
    expect(isSalesReadable(null)).toBe(true)
  })

  it('the Mars weekly briefing skips recruiting meetings even if one is handed in', () => {
    const base = { date: '2026-10-20', topics: ['t'], people: [], signals: [], commitments: [] }
    const week = buildMarsWeek(
      [
        MeetingExtractionSchema.parse({ ...base, title24: 'Sales call' }),
        MeetingExtractionSchema.parse({
          ...base,
          title24: 'Interview',
          call_type: { category: 'recruiting', source: 'user', confidence: 1 }
        })
      ],
      [],
      Date.parse('2026-10-21T12:00:00Z')
    )
    expect(JSON.stringify(week)).toContain('Sales call')
    expect(JSON.stringify(week)).not.toContain('Interview')
  })
})
