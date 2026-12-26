import { describe, expect, it } from 'vitest'
import { MeetingExtractionSchema } from './brain'
import { applyRetentionFilter } from './brain-retention-filter'
import { DEFAULT_BRAIN_RETENTION_POLICY } from './brain-retention-policy'
import { interviewerTalkShare, type RecruitingExtraction } from './brain-recruiting'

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
