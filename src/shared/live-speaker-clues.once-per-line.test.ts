import { describe, expect, it, vi } from 'vitest'

const read = vi.hoisted(() => ({ intros: 0 }))
vi.mock('./multilingual-speaker-patterns', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./multilingual-speaker-patterns')>()
  return {
    ...actual,
    extractMultilingualSelfIntro: (text: string) => {
      read.intros += 1
      return actual.extractMultilingualSelfIntro(text)
    }
  }
})

import { resolveLiveSpokenAttendeeBindings, type LiveSpokenClueLine } from './live-speaker-clues'

describe('live speaker clues over a long meeting', () => {
  it('reads each committed line once, not again for every later line', () => {
    const lines: LiveSpokenClueLine[] = Array.from({ length: 200 }, (_, i) => ({
      speaker: i % 2 ? 'them' : 'you',
      t: i * 2500,
      text: `The rollout starts in March, point ${i}.`,
      ...(i % 2 ? { name: 'Speaker 2' } : {})
    }))
    const attendees = ['Priya Raman', 'Tom Baker']
    const first = resolveLiveSpokenAttendeeBindings(lines, attendees)
    const afterFirst = read.intros
    lines.push({ speaker: 'them', t: 600_000, text: 'Hi, this is Priya from Northwind.', name: 'Speaker 3' })
    const second = resolveLiveSpokenAttendeeBindings(lines, attendees)

    expect(read.intros - afterFirst).toBeLessThan(5)
    expect(first.size).toBe(0)
    expect(second.get('Speaker 3')).toBe('Priya Raman')
  })
})
