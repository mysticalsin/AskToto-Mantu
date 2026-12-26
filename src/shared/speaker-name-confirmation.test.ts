import { describe, expect, it } from 'vitest'
import {
  ADDRESS_TIME_WINDOW_MS,
  ADDRESS_TURN_WINDOW,
  SPEAKER_NAME_LIFECYCLE,
  addressIsIndependent,
  correctSpeakerName,
  transitionSpeakerName,
  type AddressCandidate,
  type SpeakerNameLifecycle
} from './speaker-name-confirmation'

const valid = (over: Partial<AddressCandidate> = {}): AddressCandidate => ({
  speakerKey: 'cluster:speaker 2',
  turnsAway: 1,
  elapsedMs: 1_000,
  tokens: ['tony'],
  nextSpeakerKey: 'cluster:speaker 1',
  ...over
})

describe('speaker name lifecycle', () => {
  it('names unknown, suggested, confirmed, and corrected-by-user', () => {
    expect([...SPEAKER_NAME_LIFECYCLE]).toEqual(['unknown', 'suggested', 'confirmed', 'corrected-by-user'])
  })

  it('confirms only from a display-name clue and an independent address together', () => {
    expect(transitionSpeakerName('unknown', { type: 'observe', displayName: false, independentAddress: false })).toBe(
      'unknown'
    )
    expect(transitionSpeakerName('unknown', { type: 'observe', displayName: true, independentAddress: false })).toBe(
      'suggested'
    )
    expect(transitionSpeakerName('unknown', { type: 'observe', displayName: false, independentAddress: true })).toBe(
      'unknown'
    )
    expect(transitionSpeakerName('unknown', { type: 'observe', displayName: true, independentAddress: true })).toBe(
      'confirmed'
    )
    expect(transitionSpeakerName('suggested', { type: 'observe', displayName: true, independentAddress: false })).toBe(
      'suggested'
    )
    expect(transitionSpeakerName('suggested', { type: 'observe', displayName: true, independentAddress: true })).toBe(
      'confirmed'
    )
    expect(transitionSpeakerName('confirmed', { type: 'observe', displayName: true, independentAddress: false })).toBe(
      'confirmed'
    )
    expect(transitionSpeakerName('confirmed', { type: 'observe', displayName: false, independentAddress: false })).toBe(
      'confirmed'
    )
  })

  it('a manual correction is terminal over later automatic clues', () => {
    const states: SpeakerNameLifecycle[] = ['unknown', 'suggested', 'confirmed', 'corrected-by-user']
    for (const state of states) {
      expect(transitionSpeakerName(state, { type: 'correct' })).toBe('corrected-by-user')
    }
    expect(
      transitionSpeakerName('corrected-by-user', { type: 'observe', displayName: true, independentAddress: true })
    ).toBe('corrected-by-user')
  })

  it('correctSpeakerName clears a suggestion and keeps the typed name', () => {
    const line = { speaker: 'them' as const, text: 'x', t: 1, name: 'Tony Almeida', nameState: 'suggestion' as const }
    const out = correctSpeakerName(line, '  Ada Lovelace  ')
    expect(out).toMatchObject({ name: 'Ada Lovelace', nameState: 'corrected-by-user', text: 'x', speaker: 'them' })
    expect(correctSpeakerName(line, '   ')).toBe(line)
  })

  it('documents the adjacent-turn window as 2 turns and 20 seconds', () => {
    expect(ADDRESS_TURN_WINDOW).toBe(2)
    expect(ADDRESS_TIME_WINDOW_MS).toBe(20_000)
  })

  it('an address clue is independent only with a different speaker, the window, the next talker, and a real name', () => {
    const addressee = 'cluster:speaker 1'
    expect(addressIsIndependent('Tony Almeida', addressee, [valid()])).toBe(true)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ tokens: ['tony', 'almeida'] })])).toBe(true)
    expect(addressIsIndependent('Tony', addressee, [valid({ tokens: ['tony'] })])).toBe(true)
    expect(addressIsIndependent('Ana Silva', addressee, [valid({ tokens: ['ana'] })])).toBe(true)
    expect(addressIsIndependent('Ana Silva', addressee, [valid({ tokens: ['ana', 'silva'] })])).toBe(true)
    expect(addressIsIndependent('Silva Costa', addressee, [valid({ tokens: ['silva'] })])).toBe(true)

    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ speakerKey: addressee })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ turnsAway: 3 })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ turnsAway: 0 })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ elapsedMs: 20_000 })])).toBe(true)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ elapsedMs: 20_001 })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ elapsedMs: -1 })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ nextSpeakerKey: 'cluster:speaker 3' })])).toBe(
      false
    )
    expect(addressIsIndependent('Ana Silva', addressee, [valid({ tokens: ['silva'] })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ tokens: ['almeida'] })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ tokens: ['almeida', 'tony'] })])).toBe(false)
    expect(addressIsIndependent('Buddy Holiday', addressee, [valid({ tokens: ['buddy'] })])).toBe(false)
    expect(addressIsIndependent('Tony Almeida', addressee, [valid({ tokens: ['everyone'] })])).toBe(false)
    expect(addressIsIndependent('   ', addressee, [valid()])).toBe(false)
    expect(
      addressIsIndependent('Tony Almeida', addressee, [
        valid({ speakerKey: addressee, tokens: ['tony'] }),
        valid({ tokens: ['tony'] })
      ])
    ).toBe(true)
  })
})
