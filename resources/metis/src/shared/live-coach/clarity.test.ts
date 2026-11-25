import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { clarityTrigger } from './clarity'

const T0 = 1_700_000_000_000
const line = (speaker: TranscriptLine['speaker'], t: number, text: string) => ({ speaker, text, t }) as TranscriptLine
const words = (n: number): string => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')

describe('clarityTrigger', () => {
  it('flags a 45 word question spread over two lines 6 s apart', () => {
    const lines = [
      line('them', T0, 'Go ahead'),
      line('you', T0 + 4_000, words(25)),
      line('you', T0 + 10_000, `${words(20)}?`)
    ]
    expect(clarityTrigger(lines)).toEqual({ kind: 'long-question', t: T0 + 10_000 })
  })

  it('does not flag a 30 word question', () => {
    expect(clarityTrigger([line('you', T0, `${words(30)}?`)])).toBeNull()
  })

  it('does not flag a 45 word statement without a question mark', () => {
    expect(clarityTrigger([line('you', T0, `${words(45)}.`)])).toBeNull()
  })

  it('flags a check that the point landed, in English and French', () => {
    expect(clarityTrigger([line('you', T0, 'Je sais pas si ma question est claire')])).toEqual({
      kind: 'clarity-check',
      t: T0
    })
    expect(clarityTrigger([line('you', T0, 'Does that make sense?')])).toEqual({ kind: 'clarity-check', t: T0 })
  })

  it('ignores the same phrases from the other side', () => {
    expect(clarityTrigger([line('them', T0, 'Does that make sense?')])).toBeNull()
    expect(clarityTrigger([line('them', T0, 'Je sais pas si ma question est claire')])).toBeNull()
  })

  it('looks only at the newest turn', () => {
    const lines = [line('you', T0, 'Does that make sense?'), line('them', T0 + 5_000, 'Yes, go on.')]
    expect(clarityTrigger(lines)).toBeNull()
  })
})
