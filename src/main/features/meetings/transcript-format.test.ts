import { describe, expect, it } from 'vitest'
import { deriveClusterRenames } from './transcript-format'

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
