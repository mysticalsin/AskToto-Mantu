import { describe, expect, it } from 'vitest'
import { readLegacyTranscript } from './legacy-transcript'
import { deriveClusterRenames, formatTranscript } from './transcript-format'

describe('deriveClusterRenames', () => {
  const line = (t: number, name: string, speaker: 'them' | 'you' = 'them') => ({ speaker, name, t })

  it('pairs lines by time and channel, not by position', () => {
    const before = [line(1000, 'Speaker 1'), line(3000, 'Speaker 2')]
    const after = [line(500, 'Ada Quill'), line(1000, 'Speaker 1'), line(3000, 'Speaker 2')]
    expect(deriveClusterRenames(before, after)).toEqual(new Map())
  })

  it('still finds a rename when a line was added before it, and ignores the other channel', () => {
    const before = [line(2000, 'Speaker 1'), line(2000, 'Speaker 2', 'you')]
    const after = [line(1000, 'Speaker 9'), line(2000, 'Ada Quill'), line(2000, 'Speaker 2', 'you')]
    expect(deriveClusterRenames(before, after)).toEqual(new Map([['Speaker 1', 'Ada Quill']]))
  })
})

describe('a line break inside one transcript line', () => {
  it('is written as a space, so every word is read back', () => {
    const t = new Date(2026, 9, 21, 10, 0, 0).getTime()
    const written = formatTranscript([
      { speaker: 'them', text: 'first part\r\nsecond part\n\nthird\u2028fourth\u2029fifth', t },
      { speaker: 'you', text: 'next line', t: t + 1000 }
    ])
    expect(readLegacyTranscript(`## Full transcript\n\n${written}\n`, t).map((line) => line.text)).toEqual([
      'first part second part third fourth fifth',
      'next line'
    ])
  })
})
