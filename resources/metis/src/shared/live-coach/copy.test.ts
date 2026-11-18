import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY, cueText } from './copy'
import { CHECKLIST_ITEMS, CUE_TYPES } from './types'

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

  it('writes every cue as one line of at most 90 characters, even for a 120 character quote', () => {
    const text = 'send the signed contract to finance '.repeat(4).slice(0, 120)
    for (const type of CUE_TYPES) {
      for (const item of CHECKLIST_ITEMS) {
        for (const by of ['you', 'them'] as const) {
          for (const timed of [true, false]) {
            const out = cueText(type, { item, by, text: `${text}\n${text}`, timed, minutes: 12 })
            expect(out, `${type}/${item}`).not.toMatch(/[\r\n]/)
            expect(out.length, out).toBeLessThanOrEqual(90)
            expect(out.length).toBeGreaterThan(0)
          }
        }
      }
    }
  })

  it('fills the minutes into the monologue cue', () => {
    expect(cueText('pace', { minutes: 2 })).toBe('You have talked for 2 min. Ask a question and listen.')
  })

  it('keeps the share, clarity, close and commitment wording fixed', () => {
    expect(cueText('pace')).toBe('You are doing most of the talking. Hand over with a question.')
    expect(cueText('clarity', { clarity: 'long-question' })).toBe(
      'That question was long. Ask it again in one short sentence.'
    )
    expect(cueText('clarity')).toBe('Not sure it landed? Ask one short question instead.')
    expect(cueText('close', { timed: true })).toBe('Five minutes left. Agree the next step: who and when.')
    expect(cueText('close', { timed: false })).toBe('The call is wrapping up. Agree the next step: who and when.')
    const text = 'send the deck'
    expect(cueText('commitment', { by: 'you', text })).toBe('Captured your commitment: send the deck')
    expect(cueText('commitment', { by: 'them', text })).toBe('Captured their commitment: send the deck')
    expect(cueText('discovery', { item: 'impact' })).toBe('No number yet. Ask how much time or money this costs.')
  })

  it('never treats a quote as a replacement pattern', () => {
    expect(cueText('commitment', { by: 'you', text: "cost is $& and $' ok" })).toBe(
      "Captured your commitment: cost is $& and $' ok"
    )
  })
})
