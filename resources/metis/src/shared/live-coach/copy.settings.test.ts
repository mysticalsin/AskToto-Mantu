import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from './copy'

function sentences(text: string): string[] {
  return text
    .trim()
    .split(/[.!?]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

const PRIVATE_TIP =
  'During a call you get a short private tip, only for you, never shown to the other people, and only after you allow it.'

describe('Live coach settings description', () => {
  it('leads with the private tip and keeps the consent and privacy facts', () => {
    const off = LIVE_COACH_COPY.settings.description
    const on = LIVE_COACH_COPY.settings.descriptionOn
    expect(sentences(off)[0]).toBe(PRIVATE_TIP.replace(/\.$/, ''))
    expect(off.startsWith(PRIVATE_TIP)).toBe(true)
    expect(sentences(on)[0]).toBe(
      'During a call you get a short private tip, only for you, never shown to the other people'
    )
    for (const text of [off, on]) {
      expect(sentences(text).length).toBeGreaterThan(1)
      expect(text).toMatch(/Every call still asks first/)
      expect(text).toContain('Short parts of the transcript go to your company AI to check things off.')
      expect(text).toContain('never shown to the other people')
      expect(text).not.toContain('Nothing is sent to anyone')
      expect(text).not.toContain('Short private cues')
      expect(text).not.toContain('one at a time')
      expect(text).not.toMatch(/transcript[^.]*other people/)
      expect(text).not.toMatch(/[\r\n—–]/)
    }
    expect(off).toContain('only after you allow it')
    expect(on).not.toContain('only after you allow it')
    expect(off).not.toBe(on)
    expect(JSON.stringify(LIVE_COACH_COPY.settings)).not.toContain('tick the checklist')
    expect(LIVE_COACH_COPY.settings.calm).not.toContain('stays private')
    expect(LIVE_COACH_COPY.settings.description).toContain('only for you')
    expect(LIVE_COACH_COPY.settings.standard).toContain('a tip every 10 to 30 seconds')
    expect(LIVE_COACH_COPY.settings.hard).toContain('a tip every 5 to 10 seconds')
  })
})
