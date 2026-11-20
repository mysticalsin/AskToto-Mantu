import { describe, expect, it } from 'vitest'
import { readLegacyTranscript } from './legacy-transcript'
import { formatTranscript } from './transcript-format'

const start = new Date(2026, 1, 2, 10, 0, 0, 0).getTime()

describe('saved transcript clocks keep sub-second offsets', () => {
  it('a line spoken 500 ms in is not stored as the same second as the start', () => {
    const body = formatTranscript([
      { t: start, speaker: 'you', text: 'Start.' },
      { t: start + 500, speaker: 'them', text: 'Half a second later.' }
    ])
    const clocks = [...body.matchAll(/\*\*\[([^\]]+)\]/g)].map((match) => match[1])
    expect(clocks).toHaveLength(2)
    expect(clocks[1]).not.toBe(clocks[0])
    const read = readLegacyTranscript(`## Full transcript\n\n${body}`, start)
    expect(read.map((line) => line.text)).toEqual(['Start.', 'Half a second later.'])
    expect(read[1].t - read[0].t).toBe(500)
  })

  it('a meeting saved with whole-second clocks still loads', () => {
    const legacy = '**[10:00:00] You:** Saved before millisecond clocks.'
    const hit = readLegacyTranscript(`## Full transcript\n\n${legacy}`, start)
    expect(hit).toHaveLength(1)
    expect(hit[0]).toMatchObject({ speaker: 'you', text: 'Saved before millisecond clocks.', t: start })
  })
})
