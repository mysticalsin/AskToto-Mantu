import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { LIVE_COACH_COPY } from './copy'
import { initialCoachState } from './engine'
import { SCORE_DIMENSIONS, buildScorecard, type ScoreDimension, type Scorecard } from './scorecard'
import type { CaptureItem } from './types'

const T0 = 1_700_000_000_000
const at = (sec: number): number => T0 + sec * 1000
const line = (speaker: TranscriptLine['speaker'], text: string, sec: number): TranscriptLine => ({
  speaker,
  text,
  t: at(sec)
})
/** n distinct filler words that no detector reads. */
const filler = (n: number, tag = 'w'): string => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ')

const build = (lines: TranscriptLine[], coach?: Parameters<typeof buildScorecard>[0]['coach']): Scorecard =>
  buildScorecard({ lines, meetingStartMs: T0, coach })
const row = (card: Scorecard, id: ScoreDimension): Scorecard['rows'][number] => {
  const found = card.rows.find((r) => r.id === id)
  expect(found, `${id} row`).toBeDefined()
  return found as Scorecard['rows'][number]
}

const FULL_CALL: TranscriptLine[] = [
  line('you', 'Thanks for joining. The goal of today is your reporting. We have thirty minutes.', 0),
  line('them', 'Our weekly reporting takes 6 hours a week and we use spreadsheets.', 20),
  line('you', 'Who else is involved in this decision?', 40),
  line('them', 'Marie in finance and Paul in IT, we need it by Friday.', 55),
  line('you', "I'll send the deck by Friday.", 80)
]
/** One long stretch of talk from you, one short answer. */
const TALKY: TranscriptLine[] = [line('you', filler(75), 0), line('them', filler(25, 'x'), 50)]
const BALANCED: TranscriptLine[] = [
  line('you', filler(20), 0),
  line('them', filler(30, 'x'), 30),
  line('you', filler(20, 'y'), 60),
  line('them', filler(30, 'z'), 100)
]

describe('buildScorecard rows', () => {
  it('returns the six dimensions in order', () => {
    expect(build(FULL_CALL).rows.map((r) => r.id)).toEqual([...SCORE_DIMENSIONS])
  })

  it('scores listening strong for a 42% share with a 40 second longest stretch, evidence at that stretch', () => {
    const card = build(BALANCED)
    const listening = row(card, 'listening')
    expect(listening.level).toBe('strong')
    expect(listening.evidence).toEqual({ quote: BALANCED[2].text, t: BALANCED[2].t })
  })

  it('scores listening work for a 75% share, evidence at the start of the longest stretch', () => {
    const listening = row(build(TALKY), 'listening')
    expect(listening.level).toBe('work')
    expect(listening.evidence).toEqual({ quote: TALKY[0].text, t: TALKY[0].t })
  })

  it('scores listening ok between the strong and work limits', () => {
    const lines = [line('you', filler(55), 0), line('them', filler(45, 'x'), 20)]
    expect(row(build(lines), 'listening').level).toBe('ok')
  })

  it('never says you spoke too much when you mostly listened', () => {
    const lines = [line('them', filler(90, 'x'), 0), line('you', 'Right.', 40), line('them', filler(10, 'z'), 50)]
    expect(row(build(lines), 'listening').level).toBe('strong')
  })

  it('does not call discovery weak when no model ever read the topics, as in a one-to-one', () => {
    const lines = [line('them', 'The reports take about 12 hours of work.', 10)]
    const coach = { checklist: initialCoachState().checklist, captures: [] }
    const card = build(lines, coach)
    expect(row(card, 'discovery').level).toBe('ok')
    expect(card.tip?.dimension).not.toBe('discovery')
  })

  it('scores listening none when only you spoke, because a one-sided transcript says nothing about listening', () => {
    const lines = [line('you', filler(80), 0), line('you', filler(80, 'y'), 130), line('you', filler(10, 'z'), 140)]
    const listening = row(build(lines), 'listening')
    expect(listening.level).toBe('none')
    expect(listening.evidence).toBeNull()
  })

  it('scores next steps strong when a commitment line also holds a date', () => {
    const next = row(build([line('you', "I'll send the deck by Friday", 10), line('them', filler(5), 20)]), 'nextSteps')
    expect(next.level).toBe('strong')
    expect(next.evidence).toEqual({ quote: "I'll send the deck by Friday", t: at(10) })
  })

  it('scores next steps ok for a commitment without a date and none without a commitment', () => {
    const ok = row(build([line('you', "I'll send the deck to your team", 10)]), 'nextSteps')
    expect(ok.level).toBe('ok')
    expect(row(build([line('you', "I'll send the deck tomorrow", 10)]), 'nextSteps').level).toBe('strong')
    const none = row(build(TALKY), 'nextSteps')
    expect(none.level).toBe('none')
    expect(none.evidence).toBeNull()
  })

  it('scores framing from the first two minutes only', () => {
    const early = [line('you', 'The goal of today is your reporting. We have thirty minutes.', 5)]
    expect(row(build(early), 'framing').level).toBe('strong')
    const one = [line('you', 'Here is the agenda for today.', 5)]
    expect(row(build(one), 'framing').level).toBe('ok')
    const late = [line('you', 'Here is the agenda for today.', 200)]
    const framing = row(build(late), 'framing')
    expect(framing.level).toBe('none')
    expect(framing.evidence).toBeNull()
  })

  it('counts quantified lines for impact', () => {
    const two = [line('them', 'It costs us 6 hours a week', 10), line('them', 'and about 20% of the budget', 30)]
    expect(row(build(two), 'impact').level).toBe('strong')
    expect(row(build(two.slice(0, 1)), 'impact').level).toBe('ok')
    const none = row(build(TALKY), 'impact')
    expect(none.level).toBe('none')
    expect(none.evidence).toBeNull()
  })

  it('reads discovery from the local checklist alone without a coach, never above ok', () => {
    const level = row(build(FULL_CALL), 'discovery').level
    expect(['none', 'work', 'ok']).toContain(level)
    const lines = [
      line('them', 'It takes 6 hours a week', 10),
      line('them', 'we need it by Friday', 20),
      line('you', "I'll send a draft", 30)
    ]
    expect(row(build(lines), 'discovery').level).toBe('ok')
  })

  it('scores discovery strong when the coach ticked five items, evidence the earliest tick', () => {
    const lines = [
      line('them', 'Our weekly reporting takes 6 hours a week', 20),
      line('them', 'We use spreadsheets and email for it', 40),
      line('them', 'Marie and Paul decide on this', 50)
    ]
    const base = initialCoachState()
    const captures: CaptureItem[] = [
      { kind: 'pain', text: 'slow reporting', t: lines[0].t, by: 'them', source: 'model' },
      { kind: 'tool', text: 'spreadsheets', t: lines[1].t, by: 'them', source: 'model' },
      { kind: 'person', text: 'Marie', t: lines[2].t, by: 'them', source: 'model' }
    ]
    const coach = {
      checklist: {
        ...base.checklist,
        context: 'done',
        pain: 'done',
        impact: 'done',
        tools: 'done',
        stakeholders: 'done'
      } as typeof base.checklist,
      captures
    }
    const discovery = row(build(lines, coach), 'discovery')
    expect(discovery.level).toBe('strong')
    expect(discovery.evidence).toEqual({ quote: lines[0].text, t: lines[0].t })
  })

  it('scores stakeholders from person captures, and none without a coach', () => {
    const lines = [line('them', 'Marie in finance', 10), line('them', 'and Paul in IT', 20)]
    const people = (n: number): CaptureItem[] =>
      lines
        .slice(0, n)
        .map((l) => ({ kind: 'person', text: 'x', t: l.t, by: 'them', source: 'model' }) satisfies CaptureItem)
    const checklist = initialCoachState().checklist
    expect(row(build(lines, { checklist, captures: people(2) }), 'stakeholders').level).toBe('strong')
    const ok = row(build(lines, { checklist, captures: people(1) }), 'stakeholders')
    expect(ok.level).toBe('ok')
    expect(ok.evidence).toEqual({ quote: lines[0].text, t: lines[0].t })
    expect(row(build(lines), 'stakeholders').level).toBe('none')
  })

  it('gives every row a fixed note for its level', () => {
    const card = build(FULL_CALL)
    for (const r of card.rows) expect(r.note).toBe(LIVE_COACH_COPY.scorecard.notes[r.id][r.level])
  })
})

describe('buildScorecard evidence', () => {
  const fixtures: Array<[string, TranscriptLine[]]> = [
    ['a full call', FULL_CALL],
    ['a talky call', TALKY],
    ['a balanced call', BALANCED]
  ]
  it.each(fixtures)('every scored row quotes a real line with its time (%s)', (_name, lines) => {
    const card = build(lines)
    const scored = card.rows.filter((r) => r.level !== 'none')
    expect(scored.length).toBeGreaterThan(0)
    for (const r of scored) {
      expect(r.evidence, r.id).not.toBeNull()
      const match = lines.find((l) => l.text === r.evidence?.quote)
      expect(match, `${r.id} quote is a line`).toBeDefined()
      expect(r.evidence?.t, r.id).toBe(match?.t)
    }
    for (const r of card.rows.filter((x) => x.level === 'none')) expect(r.evidence, r.id).toBeNull()
  })

  it('is deterministic', () => {
    expect(JSON.stringify(build(FULL_CALL))).toBe(JSON.stringify(build(FULL_CALL)))
  })

  it('does not change its input', () => {
    const copy = JSON.stringify(FULL_CALL)
    build(FULL_CALL)
    expect(JSON.stringify(FULL_CALL)).toBe(copy)
  })

  it('ignores provisional and unknown speaker lines', () => {
    const lines: TranscriptLine[] = [
      line('unknown', "I'll send the deck by Friday", 5),
      { ...line('you', "I'll send the deck by Friday", 10), provisional: true }
    ]
    const card = build(lines)
    expect(card.rows.every((r) => r.level === 'none' && r.evidence === null)).toBe(true)
    expect(card.tip).toBeNull()
    expect(card.commitments).toEqual([])
  })
})

describe('buildScorecard tip', () => {
  it('is the listening tip, tied to its quote, when listening is the first row to work on', () => {
    const card = build(TALKY)
    expect(card.tip).toEqual({
      dimension: 'listening',
      text: LIVE_COACH_COPY.scorecard.tips.listening,
      evidence: { quote: TALKY[0].text, t: TALKY[0].t }
    })
  })

  it('never offers the next steps tip without a line to point at', () => {
    expect(build(TALKY).tip?.dimension).not.toBe('nextSteps')
  })

  it('is absent when nothing needs work', () => {
    expect(build(FULL_CALL).tip).toBeNull()
  })

  it('is absent for a transcript of unknown speakers only', () => {
    expect(build([line('unknown', filler(80), 0)]).tip).toBeNull()
  })
})

describe('buildScorecard commitments', () => {
  it('detects them from the lines without a coach', () => {
    expect(build(FULL_CALL).commitments).toEqual([
      { kind: 'commitment', text: "I'll send the deck by Friday.", t: at(80), by: 'you', source: 'local' }
    ])
  })

  it('takes the coach captures of kind commitment when a coach is given', () => {
    const captured: CaptureItem = {
      kind: 'commitment',
      text: 'Paul sends access',
      t: at(55),
      by: 'them',
      source: 'model'
    }
    const other: CaptureItem = { kind: 'pain', text: 'slow', t: at(20), by: 'them', source: 'model' }
    const card = build(FULL_CALL, { checklist: initialCoachState().checklist, captures: [other, captured] })
    expect(card.commitments).toEqual([captured])
  })
})
