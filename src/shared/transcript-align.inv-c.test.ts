import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { applySpeakerNames, type VttEntry } from './transcript-align'
import type { TranscriptLine } from './ipc'

const SEED = 20261128
const WORDS = 'north plan budget stays'

function them(text: string, t: number, extra: Partial<TranscriptLine> = {}): TranscriptLine {
  return { speaker: 'them', text, t, ...extra }
}

function cue(name: string, text: string, tMs: number): VttEntry {
  return { name, text, tSec: tMs / 1000 }
}

describe('INV-32 speaker names', () => {
  it('INV-32 one cue names the line and two competing cues fail closed in either order', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.integer({ min: 0, max: 40_000 }), (northFirst, t) => {
        const line = them(WORDS, t)
        const north = cue('North Person', WORDS, t)
        const south = cue('South Person', WORDS, t)
        const one = applySpeakerNames([line], [north])
        expect(one.lines[0]?.speaker).toBe('them')
        expect(one.lines[0]?.text).toBe(WORDS)
        expect(one.lines[0]?.t).toBe(t)
        expect(one.lines[0]?.name).toBe('North Person')
        const both = applySpeakerNames([line], northFirst ? [north, south] : [south, north])
        expect(both.lines[0]).toBe(line)
        expect(both.lines[0]?.name).toBeUndefined()
      }),
      { seed: SEED, numRuns: 100 }
    )
  })

  it('INV-32 a user correction and an established name stay untouched', () => {
    const corrected = them(WORDS, 1_000, { name: 'Kept Person', nameState: 'corrected-by-user' })
    const established = them(WORDS, 2_000, { name: 'Kept Person' })
    const cues = [cue('North Person', WORDS, 1_000), cue('North Person', WORDS, 2_000)]
    const out = applySpeakerNames([corrected, established], cues)
    expect(out.lines[0]).toBe(corrected)
    expect(out.lines[1]).toBe(established)
  })

  it('INV-32 the operator name fills a you line and a weak cue assigns nothing', () => {
    const mine = { speaker: 'you' as const, text: 'hello there friend', t: 5_000 }
    const named = applySpeakerNames([mine], [], { operatorName: 'North Person' })
    expect(named.lines[0]?.name).toBe('North Person')
    expect(named.lines[0]?.speaker).toBe('you')
    const far = them(WORDS, 0)
    const late = applySpeakerNames([far], [cue('North Person', WORDS, 46_001)])
    expect(late.lines[0]).toBe(far)
    const shortCue = applySpeakerNames([them(WORDS, 0)], [cue('North Person', 'north plan', 0)])
    expect(shortCue.lines[0]?.name).toBeUndefined()
    const reserved = applySpeakerNames([them(WORDS, 0)], [cue('__operator__', WORDS, 0)])
    expect(reserved.lines[0]?.name).toBeUndefined()
  })
})
