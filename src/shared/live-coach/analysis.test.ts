import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import {
  COACH_DIGEST_MAX_CHARS,
  COACH_WINDOW_MAX_CHARS,
  COACH_WINDOW_MAX_LINES,
  CoachAnalyzeRequestSchema,
  CoachAnalyzeResultSchema,
  CoachModelOutputSchema,
  coachWindow,
  nextAnalysisDue,
  verifyAnalysis,
  type CoachModelOutput,
  type CoachSentLine
} from './analysis'

const T0 = 1_700_000_000_000
const sent: CoachSentLine[] = [
  { speaker: 'them', text: 'Honestly the weekly reporting eats two days of my team', t: T0 + 1000 },
  { speaker: 'you', text: "I'll send you the draft proposal on Thursday", t: T0 + 9000 }
]
const empty: CoachModelOutput = { checklist: [], captures: [] }

describe('verifyAnalysis', () => {
  it('keeps a capture whose quote sits in a sent line and takes t and by from that line', () => {
    const out = verifyAnalysis(
      {
        ...empty,
        captures: [
          { kind: 'commitment', text: 'Send the draft', quote: 'send you the draft proposal', by: 'them' },
          { kind: 'pain', text: 'Reporting takes two days', quote: 'weekly reporting eats two days', by: null }
        ]
      },
      sent
    )
    expect(out.captures).toEqual([
      { kind: 'commitment', text: 'Send the draft', t: T0 + 9000, by: 'you', source: 'model', due: true },
      { kind: 'pain', text: 'Reporting takes two days', t: T0 + 1000, by: null, source: 'model' }
    ])
  })

  it('drops a quote that is in no sent line', () => {
    const out = verifyAnalysis(
      {
        ...empty,
        captures: [{ kind: 'tool', text: 'Spreadsheet', quote: 'they live in a giant spreadsheet', by: null }]
      },
      sent
    )
    expect(out.captures).toEqual([])
  })

  it('drops a quote under 12 characters', () => {
    const out = verifyAnalysis(
      { ...empty, captures: [{ kind: 'pain', text: 'Two days', quote: 'two days', by: null }] },
      sent
    )
    expect(out.captures).toEqual([])
  })

  it('drops a checklist tick with an invented quote and keeps a real one with the line t', () => {
    const out = verifyAnalysis(
      {
        ...empty,
        checklist: [
          { item: 'pain', quote: 'we are losing customers every month' },
          { item: 'impact', quote: 'eats two days of my team' }
        ]
      },
      sent
    )
    expect(out.checklist).toEqual([{ item: 'impact', t: T0 + 1000, quote: 'eats two days of my team' }])
  })

  it('ignores case, extra spaces, smart quotes, dashes and minor punctuation while requiring 4 words and 12 chars', () => {
    const out = verifyAnalysis({ ...empty, checklist: [{ item: 'pain', quote: 'THE  weekly   REPORTING eats' }] }, sent)
    expect(out.checklist).toHaveLength(1)
    expect(out.checklist[0].t).toBe(T0 + 1000)

    const punctuated: CoachSentLine[] = [
      { speaker: 'them', text: 'Wait — honestly, isn’t the weekly-reporting eating two days?', t: T0 + 2000 },
      { speaker: 'you', text: 'I’ll send you the draft proposal, on Thursday!', t: T0 + 9000 }
    ]
    const matched = verifyAnalysis(
      {
        ...empty,
        checklist: [{ item: 'pain', quote: 'isnt the weekly reporting eating two days' }],
        captures: [
          {
            kind: 'commitment',
            text: 'Send draft Thursday',
            quote: "I'll send you the draft proposal on Thursday",
            by: 'you'
          }
        ]
      },
      punctuated
    )
    expect(matched.checklist).toEqual([
      { item: 'pain', t: T0 + 2000, quote: 'isnt the weekly reporting eating two days' }
    ])
    expect(matched.captures).toHaveLength(1)
    expect(matched.captures[0].t).toBe(T0 + 9000)

    // Still rejects under 4 words even if >= 12 normalized chars
    const shortWords = verifyAnalysis(
      { ...empty, checklist: [{ item: 'pain', quote: 'weekly reporting eating' }] },
      punctuated
    )
    expect(shortWords.checklist).toEqual([])
  })
})

describe('coachWindow', () => {
  const line = (i: number, over: Partial<TranscriptLine> = {}): TranscriptLine =>
    ({ speaker: i % 2 ? 'you' : 'them', text: `line number ${i}`, t: T0 + i * 1000, ...over }) as TranscriptLine

  it('never returns provisional or unknown lines', () => {
    const lines = [line(1), line(2, { provisional: true }), line(3, { speaker: 'unknown' }), line(4)]
    expect(coachWindow(lines, 0).map((l) => l.t)).toEqual([T0 + 1000, T0 + 4000])
  })

  it('never returns more than 80 lines and keeps the newest', () => {
    const lines = Array.from({ length: 200 }, (_, i) => line(i))
    const out = coachWindow(lines, 0)
    expect(out).toHaveLength(COACH_WINDOW_MAX_LINES)
    expect(out[out.length - 1].t).toBe(T0 + 199_000)
    expect(out[0].t).toBe(T0 + 120_000)
  })

  it('never returns more than 3000 characters and keeps the newest', () => {
    const long = 'x'.repeat(500)
    const lines = Array.from({ length: 20 }, (_, i) => line(i, { text: long }))
    const out = coachWindow(lines, 0)
    expect(out.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(COACH_WINDOW_MAX_CHARS)
    expect(out.length).toBeGreaterThan(0)
    expect(out[out.length - 1].t).toBe(T0 + 19_000)
  })

  it('starts 60 seconds before the last line already sent', () => {
    const lines = [line(0), line(30), line(50), line(70)]
    expect(coachWindow(lines, T0 + 100_000).map((l) => l.t)).toEqual([T0 + 50_000, T0 + 70_000])
  })
})

describe('nextAnalysisDue', () => {
  const base = {
    nowMs: 100_000,
    lastAtMs: 85_000,
    minIntervalMs: 15_000,
    inFlight: false,
    newFinalLines: 1,
    failures: 0,
    pausedUntilMs: 0
  }
  it('is due at 15 s and not at 14.9 s', () => {
    expect(nextAnalysisDue(base)).toBe(true)
    expect(nextAnalysisDue({ ...base, nowMs: 99_900 })).toBe(false)
  })
  it('follows the level interval: 5 s strict, 10 s standard', () => {
    expect(nextAnalysisDue({ ...base, minIntervalMs: 5_000, lastAtMs: 95_000 })).toBe(true)
    expect(nextAnalysisDue({ ...base, minIntervalMs: 5_000, lastAtMs: 95_100 })).toBe(false)
    expect(nextAnalysisDue({ ...base, minIntervalMs: 10_000, lastAtMs: 90_000 })).toBe(true)
    expect(nextAnalysisDue({ ...base, minIntervalMs: 10_000, lastAtMs: 90_100 })).toBe(false)
  })
  it('never runs faster than every 5 s, whatever the interval asked for', () => {
    expect(nextAnalysisDue({ ...base, minIntervalMs: 0, lastAtMs: 96_000 })).toBe(false)
    expect(nextAnalysisDue({ ...base, minIntervalMs: 0, lastAtMs: 95_000 })).toBe(true)
  })
  it('is not due while a call is in flight, with no new lines, or before the pause ends', () => {
    expect(nextAnalysisDue({ ...base, inFlight: true })).toBe(false)
    expect(nextAnalysisDue({ ...base, newFinalLines: 0 })).toBe(false)
    expect(nextAnalysisDue({ ...base, pausedUntilMs: 100_001 })).toBe(false)
    expect(nextAnalysisDue({ ...base, pausedUntilMs: 100_000 })).toBe(true)
  })
})

describe('schemas', () => {
  const request = {
    meetingStartedAt: T0,
    lines: [{ speaker: 'you', text: 'hello there', t: T0 }],
    open: ['pain']
  }
  it('accepts a well formed request', () => {
    expect(CoachAnalyzeRequestSchema.safeParse(request).success).toBe(true)
  })
  it('rejects an extra key, 81 lines and a 601 character text', () => {
    expect(CoachAnalyzeRequestSchema.safeParse({ ...request, extra: 1 }).success).toBe(false)
    const many = Array.from({ length: 81 }, () => request.lines[0])
    expect(CoachAnalyzeRequestSchema.safeParse({ ...request, lines: many }).success).toBe(false)
    const long = [{ ...request.lines[0], text: 'y'.repeat(601) }]
    expect(CoachAnalyzeRequestSchema.safeParse({ ...request, lines: long }).success).toBe(false)
  })
  it('accepts the pre-call notes as one string up to the 2400 cap, and nothing longer or of another type', () => {
    expect(COACH_DIGEST_MAX_CHARS).toBe(2400)
    const ok = (brief: unknown): boolean => CoachAnalyzeRequestSchema.safeParse({ ...request, brief }).success
    expect(ok('Company: Acme Corp')).toBe(true)
    expect(ok('y'.repeat(COACH_DIGEST_MAX_CHARS))).toBe(true)
    expect(ok('y'.repeat(COACH_DIGEST_MAX_CHARS + 1))).toBe(false)
    expect(ok({ company: 'Acme Corp' })).toBe(false)
    expect(ok(['Company: Acme Corp'])).toBe(false)
  })
  it('checks the shape of a result', () => {
    expect(CoachAnalyzeResultSchema.safeParse({ kind: 'unavailable' }).success).toBe(true)
    expect(CoachAnalyzeResultSchema.safeParse({ kind: 'ok', output: empty }).success).toBe(true)
    expect(CoachAnalyzeResultSchema.safeParse({ kind: 'ok' }).success).toBe(false)
    expect(CoachAnalyzeResultSchema.safeParse({ kind: 'nope' }).success).toBe(false)
  })

  it('keeps a calm intensity and an authoritative source map on an ok result', () => {
    const parsed = CoachAnalyzeRequestSchema.safeParse({ ...request, intensity: 'calm' })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.intensity).toBe('calm')
    const insight = {
      kind: 'answer',
      say: 'The renewal is in May.',
      why: 'The kickoff note says so.',
      evidenceQuote: 'the renewal is in may this year',
      sourceRef: 'B1',
      confidence: 0.9
    }
    const output = CoachModelOutputSchema.safeParse({ checklist: [], captures: [], insights: [insight] })
    expect(output.success).toBe(true)
    if (output.success) expect(output.data.insights?.[0]?.kind).toBe('answer')
    const bad = CoachModelOutputSchema.safeParse({
      checklist: [],
      captures: [],
      insights: [{ ...insight, sourceRef: 'B9' }]
    })
    expect(bad.success).toBe(false)
    const ok = CoachAnalyzeResultSchema.safeParse({
      kind: 'ok',
      output: empty,
      sources: [{ ref: 'B1', source: 'Acme Kickoff', date: '10 Nov', text: 'Renewal is in May.' }]
    })
    expect(ok.success).toBe(true)
    if (ok.success && ok.data.kind === 'ok') expect(ok.data.sources?.[0]?.ref).toBe('B1')

    // C1..C6 context refs, up to 160/140 say/why, and up to 14 sources total
    const ctxInsight = {
      ...insight,
      say: 'a'.repeat(160),
      why: 'b'.repeat(140),
      sourceRef: 'C6'
    }
    expect(CoachModelOutputSchema.safeParse({ checklist: [], captures: [], insights: [ctxInsight] }).success).toBe(true)
    expect(
      CoachModelOutputSchema.safeParse({
        checklist: [],
        captures: [],
        insights: [{ ...ctxInsight, say: 'a'.repeat(161) }]
      }).success
    ).toBe(false)
    expect(
      CoachModelOutputSchema.safeParse({
        checklist: [],
        captures: [],
        insights: [{ ...ctxInsight, why: 'b'.repeat(141) }]
      }).success
    ).toBe(false)
    expect(
      CoachModelOutputSchema.safeParse({ checklist: [], captures: [], insights: [{ ...ctxInsight, sourceRef: 'C7' }] })
        .success
    ).toBe(false)
    const fourteen = [
      ...['B1', 'B2', 'B3', 'B4'],
      ...['I1', 'I2', 'I3', 'I4'],
      ...['C1', 'C2', 'C3', 'C4', 'C5', 'C6']
    ].map((ref) => ({ ref, source: 'Src', date: null, text: 'Fact' }))
    expect(CoachAnalyzeResultSchema.safeParse({ kind: 'ok', output: empty, sources: fourteen }).success).toBe(true)
    expect(
      CoachAnalyzeResultSchema.safeParse({
        kind: 'ok',
        output: empty,
        sources: [...fourteen, { ref: 'B5', source: 'Extra', date: null, text: 'Too many' }]
      }).success
    ).toBe(false)
  })
})

describe('CoachAnalyzeRequestSchema carries what the model needs to be on point', () => {
  it('accepts the meeting type, the goal, what was already shown and speaker names', () => {
    const request = {
      meetingStartedAt: T0,
      lines: [{ speaker: 'them', name: 'Dana', text: 'hello there', t: T0 }],
      open: [],
      mode: 'meeting',
      goal: 'agree a start date',
      shown: ['What would make this workable?']
    }
    expect(CoachAnalyzeRequestSchema.safeParse(request).success).toBe(true)
    expect(CoachAnalyzeRequestSchema.safeParse({ ...request, goal: 'x'.repeat(161) }).success).toBe(false)
  })
})
