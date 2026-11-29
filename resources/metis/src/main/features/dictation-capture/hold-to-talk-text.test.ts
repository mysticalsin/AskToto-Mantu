import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { holdToTalkText } from './hold-to-talk-text'

describe('hold to talk is text, not a meeting speaker', () => {
  it('keeps the words and drops a speaker label', () => {
    expect(holdToTalkText('Send the checklist on Friday.')).toBe('Send the checklist on Friday.')
    expect(holdToTalkText('Speaker 1: Send the checklist.')).toBe('Send the checklist.')
    expect(holdToTalkText('Unknown speaker 2: Bonjour.')).toBe('Bonjour.')
  })

  it('the hold path does not label who spoke', () => {
    const host = readFileSync(new URL('./capture-host.ts', import.meta.url), 'utf8')
    const wiring = readFileSync(new URL('./standalone-wiring.ts', import.meta.url), 'utf8')
    expect(host).toContain('holdToTalkText')
    expect(host).not.toMatch(/speaker-id|labelThemAudio|speakerEmbed/)
    expect(wiring).not.toMatch(/speaker-id|labelThemAudio|speakerEmbed/)
  })
})
