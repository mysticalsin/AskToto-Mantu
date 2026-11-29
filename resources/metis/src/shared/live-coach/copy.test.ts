import { describe, expect, it } from 'vitest'
import { coachCueLabel, LIVE_COACH_COPY, cueLine } from './copy'
import { CHECKLIST_ITEMS, CUE_TYPES, type CueType } from './types'

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

describe('live coach copy', () => {
  it('holds no em dash or en dash in any string', () => {
    const all = strings(LIVE_COACH_COPY)
    expect(all.length).toBeGreaterThan(50)
    for (const s of all) {
      for (const code of [0x2014, 0x2013]) expect(s.includes(String.fromCharCode(code)), s).toBe(false)
    }
  })

  it('writes every chip, say line and why as one line of at most 90 characters, even for a 120 character quote', () => {
    const text = 'send the signed contract to finance '.repeat(4).slice(0, 120)
    for (const type of CUE_TYPES) {
      for (const item of CHECKLIST_ITEMS) {
        for (const by of ['you', 'them'] as const) {
          for (const timed of [true, false]) {
            const line = cueLine(type, { item, by, text: `${text}\n${text}`, timed, minutes: 12 })
            for (const part of [line.chip, line.say, line.why]) {
              expect(part, `${type}/${item}`).not.toMatch(/[\r\n]/)
              expect(part.length, part).toBeLessThanOrEqual(90)
              expect(part.length, `${type}/${item}`).toBeGreaterThan(0)
            }
          }
        }
      }
    }
  })

  it('fills the minutes into the monologue why', () => {
    expect(cueLine('pace', { minutes: 2 })).toEqual({
      chip: 'Hand over',
      say: 'What does that look like on your side?',
      why: 'You have talked for 2 min.'
    })
  })

  it('keeps the share, clarity, close and commitment wording fixed', () => {
    expect(cueLine('pace')).toEqual({
      chip: 'Hand over',
      say: 'What is your take on this?',
      why: 'You are doing most of the talking.'
    })
    expect(cueLine('clarity', { clarity: 'long-question' })).toEqual({
      chip: 'Keep it short',
      say: 'Let me put that more simply.',
      why: 'That question ran long.'
    })
    expect(cueLine('clarity')).toEqual({
      chip: 'Keep it short',
      say: 'What is your first reaction?',
      why: 'A short question lands better than asking if it was clear.'
    })
    expect(cueLine('close', { timed: true })).toEqual({
      chip: 'Wrap up',
      say: 'Before we wrap up, who does what, and by when?',
      why: 'Five minutes left, no next step yet.'
    })
    expect(cueLine('close', { timed: false })).toEqual({
      chip: 'Wrap up',
      say: 'Before we wrap up, who does what, and by when?',
      why: 'The call is wrapping up, no next step yet.'
    })
    const text = 'send the deck'
    expect(cueLine('commitment', { by: 'you', text })).toEqual({
      chip: 'Pin a date',
      say: 'When do you need that from me?',
      why: 'You promised: send the deck'
    })
    expect(cueLine('commitment', { by: 'them', text })).toEqual({
      chip: 'Pin a date',
      say: 'When could you get that to me?',
      why: 'They promised: send the deck'
    })
  })

  it('gives every discovery item its question as the say line and its own why', () => {
    const whys = {
      context: 'Their context has not come up yet.',
      pain: 'No pain point yet.',
      impact: 'No number yet.',
      tools: 'Their current tools have not come up yet.',
      stakeholders: 'Nobody else has been named yet.',
      timeline: 'No date yet.',
      nextStep: 'No next step yet.'
    }
    for (const item of CHECKLIST_ITEMS) {
      const line = cueLine('discovery', { item })
      expect(line.chip, item).toBe('Go deeper')
      expect(line.why, item).toBe(whys[item])
      expect(line.say, item).not.toBe('')
      expect(line.say, item).toBe(LIVE_COACH_COPY.ask[item])
    }
    expect(LIVE_COACH_COPY.ask.impact).toBe('How many hours a week does this take?')
  })

  it('has the panel strings', () => {
    expect(LIVE_COACH_COPY.buttons).toEqual({ done: 'Used it', notUseful: 'Skip' })
    expect(LIVE_COACH_COPY.thenAsk).toBe('Then ask')
    expect(LIVE_COACH_COPY.nextLabel).toBe('Next question')
    expect(LIVE_COACH_COPY.followUps).toBe('{n} follow-ups saved for after the call')
    expect(LIVE_COACH_COPY.followUpsOne).toBe('1 follow-up saved for after the call')
  })

  it('tells the truth in Settings: a private tip, transcript excerpts go to the AI, nobody on the call sees it', () => {
    const text = LIVE_COACH_COPY.settings.description
    expect(text.startsWith('During a call you get a short private tip, only for you, never shown to the other people')).toBe(
      true
    )
    expect(text).not.toContain('Nothing is sent to anyone')
    expect(text).toContain('Short parts of the transcript go to your company AI to check things off.')
    expect(JSON.stringify(LIVE_COACH_COPY.settings)).not.toContain('tick the checklist')
    expect(text).toContain('never shown to the other people')
    expect(text).not.toMatch(/transcript[^.]*other people/)
    expect(text.split(/[.!?]+/).filter((part) => part.trim()).length).toBe(3)
  })

  it('gives every scorecard tip as one short sentence', () => {
    for (const tip of Object.values(LIVE_COACH_COPY.scorecard.tips)) {
      expect(tip, tip).not.toMatch(/[\r\n]/)
      expect(tip.length, tip).toBeLessThanOrEqual(90)
      expect(tip.endsWith('.'), tip).toBe(true)
    }
  })

  it('maps every cue kind onto ACT NOW, CONSIDER or REMEMBER', () => {
    const expected: Record<CueType, string> = {
      objection: 'ACT NOW',
      risk: 'ACT NOW',
      pace: 'ACT NOW',
      close: 'ACT NOW',
      commitment: 'ACT NOW',
      action: 'ACT NOW',
      discovery: 'CONSIDER',
      clarity: 'CONSIDER',
      next: 'CONSIDER',
      'next-move': 'CONSIDER',
      reference: 'CONSIDER',
      context: 'CONSIDER',
      answer: 'REMEMBER',
      recap: 'REMEMBER'
    }
    for (const type of CUE_TYPES) expect(coachCueLabel(type), type).toBe(expected[type])
    expect(new Set(CUE_TYPES.map((type) => coachCueLabel(type)))).toEqual(new Set(['ACT NOW', 'CONSIDER', 'REMEMBER']))
  })

  it('names the grounded insight chips in one short line', () => {
    expect(LIVE_COACH_COPY.chips).toMatchObject({
      objection: 'Handle objection',
      answer: 'From memory',
      risk: 'Spot risk',
      'next-move': 'Next move',
      recap: 'Wrap up'
    })
    for (const chip of Object.values(LIVE_COACH_COPY.chips)) {
      expect(chip.length, chip).toBeLessThanOrEqual(90)
      expect(chip).not.toMatch(/[\u2013\u2014]/)
    }
  })

  it('never treats a quote as a replacement pattern', () => {
    expect(cueLine('commitment', { by: 'you', text: "cost is $& and $' ok" }).why).toBe(
      "You promised: cost is $& and $' ok"
    )
  })
})
