import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from './copy'

function sentences(text: string): string[] {
  return text
    .trim()
    .split(/[.!?]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

describe('Live coach settings description', () => {
  it('is one sentence and keeps the consent and privacy facts', () => {
    const off = LIVE_COACH_COPY.settings.description
    const on = LIVE_COACH_COPY.settings.descriptionOn
    for (const text of [off, on]) {
      expect(sentences(text)).toHaveLength(1)
      expect(text).toMatch(/every call still asks first/)
      expect(text.toLowerCase()).toContain('short parts of the transcript go to your company ai')
      expect(text.toLowerCase()).toContain('nothing is shown to other people on the call')
      expect(text).not.toContain('Nothing is sent to anyone')
      expect(text).not.toContain('Short private cues')
      expect(text).not.toContain('one at a time')
      expect(text).not.toMatch(/[\r\n—–]/)
    }
    expect(off).toMatch(/^Off until you turn it on/)
    expect(on).not.toMatch(/^Off until you turn it on/)
    expect(off).not.toBe(on)
    expect(JSON.stringify(LIVE_COACH_COPY.settings)).not.toContain('tick the checklist')
  })
})
