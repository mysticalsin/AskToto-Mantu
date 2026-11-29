import { describe, expect, it } from 'vitest'
import { lineOffLoopBatch, preflightLineFlagsOffLoop, safeJsonValuesOffLoop, structuredCloneValuesOffLoop } from './line-off-loop'

function safeJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
}

describe('line codec worker', () => {
  it('matches JSON escaping and per-element structuredClone, including a batch boundary', async () => {
    const word = { text: 'a<b>', language: 'en', startMs: 0, endMs: 1 }
    const line = {
      speaker: 'you',
      text: 'a<b> c>d',
      t: -0,
      name: undefined,
      missing: null,
      speech: { words: [word, word], ok: true, n: Number.NaN }
    }
    const lines = Array.from({ length: lineOffLoopBatch + 1 }, () => ({ ...line, speech: { ...line.speech, words: [word, word] } }))
    lines[0].speech.words = [word, word]
    const cycle: { n: number; self?: object } = { n: 1 }
    cycle.self = cycle
    const hole: unknown[] = []
    hole[0] = 'a<b>'
    hole[2] = -0
    const json = await safeJsonValuesOffLoop(lines)
    expect(json).toEqual(lines.map((item) => safeJson(item)))
    const cloned = (await structuredCloneValuesOffLoop(lines)) as Array<{ speech: { words: unknown[]; n: number }; t: number }>
    expect(cloned).toEqual(structuredClone(lines))
    expect(cloned[0].speech.words[0]).toBe(cloned[0].speech.words[1])
    expect(cloned[0].speech.words[0]).not.toBe(cloned[1].speech.words[0])
    expect(Object.is(cloned[0].t, -0)).toBe(true)
    expect(Number.isNaN(cloned[0].speech.n)).toBe(true)
    const extra = (await structuredCloneValuesOffLoop([cycle, hole])) as [{ self: object }, unknown[]]
    expect(extra[0].self).toBe(extra[0])
    expect(1 in extra[1]).toBe(false)
    expect(Object.is(extra[1][2], -0)).toBe(true)
  })

  it('applies the synchronous field and record limits off the main thread', async () => {
    const limits = { maxFieldBytes: 32, maxRecordBytes: 10_000 }
    const line = { speaker: 'you', text: 'a<b>', t: 1, speech: { words: [{ text: 'a<b>' }] } }
    const wide = { ...line, text: 'x'.repeat(limits.maxFieldBytes + 1) }
    const flags = await preflightLineFlagsOffLoop([line, wide, Number.POSITIVE_INFINITY], limits)
    expect(flags).toEqual([true, false, false])
    const tight = await preflightLineFlagsOffLoop([line], { maxFieldBytes: 32, maxRecordBytes: 8 })
    expect(tight).toEqual([false])
    const many = await preflightLineFlagsOffLoop(Array.from({ length: lineOffLoopBatch + 1 }, () => line), limits)
    expect(many).toEqual(Array.from({ length: lineOffLoopBatch + 1 }, () => true))
  })
})
