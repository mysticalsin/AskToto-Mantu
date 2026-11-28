import { describe, expect, it } from 'vitest'
import { README, readmeIsStale } from './transcript-markdown-documents'

describe('meetings folder note', () => {
  it('does not say every copilot session is saved', () => {
    expect(README).not.toContain('Every meeting you run the copilot in is')
    expect(README).toContain('A meeting Métis records is')
    expect(README).not.toContain('your agents')
    expect(README).not.toContain('your Dust agents')
  })

  it('replaces only the older note that made that claim', () => {
    expect(readmeIsStale('Every meeting you run the copilot in is saved here automatically.')).toBe(true)
    expect(readmeIsStale(README)).toBe(false)
    expect(readmeIsStale('A note I wrote myself.')).toBe(false)
  })
})
