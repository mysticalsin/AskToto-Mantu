import { describe, expect, it } from 'vitest'
import { Chunker } from './chunker'
import type { AudioFrame } from '../core/types'

const frame = (atMs: number, speakerId: string | null, ms = 500): AudioFrame => ({
  atMs,
  speakerId,
  pcm16: new Int16Array((ms / 1000) * 16_000).fill(1),
  sampleRate: 16_000
})

describe('Chunker', () => {
  it('cuts a mixed stream into 5 s chunks', () => {
    const c = new Chunker()
    const out = []
    for (let i = 0; i < 20; i++) out.push(...c.push(frame(i * 500, null)))
    expect(out.map((x) => [x.startMs, x.endMs, x.speakerId])).toEqual([
      [0, 5000, null],
      [5000, 10000, null]
    ])
    expect(out[0].pcm16.length).toBe(80_000)
    expect(c.bufferedSamples()).toBe(0)
  })

  it('keeps one stream per speaker', () => {
    const c = new Chunker()
    const out = []
    for (let i = 0; i < 10; i++) {
      out.push(...c.push(frame(i * 500, 'a')))
      out.push(...c.push(frame(i * 500, 'b')))
    }
    expect(out.map((x) => x.speakerId).sort()).toEqual(['a', 'b'])
    expect(out.every((x) => x.endMs - x.startMs === 5000)).toBe(true)
  })

  it('flushes partials in start order and drops without emitting', () => {
    const c = new Chunker()
    c.push(frame(1000, 'b'))
    c.push(frame(0, 'a'))
    const fl = c.flush()
    expect(fl.map((x) => x.speakerId)).toEqual(['a', 'b'])
    expect(c.flush()).toEqual([])

    c.push(frame(0, 'a'))
    c.push(frame(0, null))
    expect(c.drop()).toBe(16_000)
    expect(c.flush()).toEqual([])
  })
})
