import { describe, expect, it } from 'vitest'
import { createPreDecodeCursor, joinDictationSegments } from './pre-decode'

const FRAME = 800
const speech = (n = FRAME): Float32Array => new Float32Array(n).fill(0.05)
const quiet = (n = FRAME): Float32Array => new Float32Array(n)

describe('dictation pre-decode cursor', () => {
  it('cuts once 2s of speech is followed by 0.5s of trailing quiet, at the middle of that pause', () => {
    const cursor = createPreDecodeCursor()
    for (let i = 0; i < 50; i++) expect(cursor.note(speech())).toBeNull()
    for (let i = 0; i < 8; i++) expect(cursor.note(quiet())).toBeNull()
    expect(cursor.note(quiet())).toBeNull()
    const cut = cursor.note(quiet())
    expect(cut).not.toBeNull()
    expect(cut?.start).toBe(0)
    expect(cut?.end).toBeGreaterThan(40_000)
    expect(cut?.end).toBeLessThan(48_000)
    for (let i = 0; i < 6; i++) expect(cursor.note(quiet())).toBeNull()
  })

  it('does not cut on 2s of speech with a short gap, nor on a long pause after less than 2s', () => {
    const short = createPreDecodeCursor()
    for (let i = 0; i < 38; i++) expect(short.note(speech())).toBeNull()
    for (let i = 0; i < 16; i++) expect(short.note(quiet())).toBeNull()

    const gapped = createPreDecodeCursor()
    for (let i = 0; i < 24; i++) expect(gapped.note(speech())).toBeNull()
    for (let i = 0; i < 6; i++) expect(gapped.note(quiet())).toBeNull()
    for (let i = 0; i < 24; i++) expect(gapped.note(speech())).toBeNull()
    let cut: { start: number; end: number } | null = null
    for (let i = 0; i < 10; i++) cut = gapped.note(quiet()) ?? cut
    expect(cut).not.toBeNull()
    expect(cut?.start).toBe(0)
  })

  it('emits a second cut for a second pause and leaves the tail uncut', () => {
    const cursor = createPreDecodeCursor()
    const cuts: Array<{ start: number; end: number }> = []
    const push = (kind: 'speech' | 'quiet', frames: number): void => {
      for (let i = 0; i < frames; i++) {
        const cut = cursor.note(kind === 'speech' ? speech() : quiet())
        if (cut) cuts.push(cut)
      }
    }
    push('speech', 50)
    push('quiet', 12)
    push('speech', 50)
    push('quiet', 12)
    push('speech', 20)
    expect(cuts).toHaveLength(2)
    expect(cuts[1]?.start).toBe(cuts[0]?.end)
    expect(cuts[0]?.end).toBeGreaterThan(40_000)
    expect(cuts[1]?.end).toBeGreaterThan(cuts[1]?.start ?? 0)
  })

  it('ignores an empty frame and treats a non-finite frame as quiet without throwing', () => {
    const cursor = createPreDecodeCursor()
    expect(cursor.note(new Float32Array(0))).toBeNull()
    const broken = speech()
    broken[3] = Number.NaN
    broken[4] = Number.POSITIVE_INFINITY
    expect(() => cursor.note(broken)).not.toThrow()
    cursor.reset()
    for (let i = 0; i < 50; i++) cursor.note(speech())
    const nan = quiet()
    nan.fill(Number.NaN)
    for (let i = 0; i < 9; i++) expect(cursor.note(nan)).toBeNull()
    expect(cursor.note(nan)).not.toBeNull()
  })

  it('joins segment text with one space and drops blanks', () => {
    expect(joinDictationSegments([' alpha ', '', '  ', 'beta'])).toBe('alpha beta')
    expect(joinDictationSegments([])).toBe('')
    expect(joinDictationSegments(['   '])).toBe('')
  })
})
