import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LIVE_COACH_COPY } from './copy'

const PINNED_SENTENCES = [
  'Off until you turn it on, and every call still asks first.',
  'Short private cues while you record a call, one at a time.',
  'Short parts of the transcript go to your company AI to check things off.',
  'Nothing is shown to other people on the call while Métis is hidden from screen share.'
] as const

const PINNED_SETTINGS_DESCRIPTION = PINNED_SENTENCES.join(' ')

function sentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

describe('Live coach settings description', () => {
  it('equals the pinned paragraph, including short private cues one at a time', () => {
    const text = LIVE_COACH_COPY.settings.description
    expect(text).toBe(PINNED_SETTINGS_DESCRIPTION)
    expect(text).toBe(text.trim())
    expect(text).not.toMatch(/[\r\n\u2014\u2013]/)
    expect(text).not.toMatch(/ {2,}/)
    expect(sentences(text)).toEqual([...PINNED_SENTENCES])
    expect(text).toContain('Short private cues while you record a call, one at a time.')
    expect(text).not.toMatch(/one at a time,/)
    expect(text).toMatch(/every call still asks first/)
    expect(text.toLowerCase()).toContain('short parts of the transcript go to your company ai')
    expect(text.toLowerCase()).toContain(
      'nothing is shown to other people on the call while métis is hidden from screen share'
    )
    expect(text).not.toContain('Nothing is sent to anyone')
    expect(text).not.toContain('tick the checklist')
    expect(JSON.stringify(LIVE_COACH_COPY.settings)).not.toContain('tick the checklist')
    expect(text).not.toMatch(/macOS|Windows|darwin|win32/i)
    const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
    const design = readFileSync(join(root, 'DESIGN.md'), 'utf8')
    const row = `| Settings description | ${PINNED_SETTINGS_DESCRIPTION} |`
    expect(design).toContain(row)
    expect(design).not.toContain('descriptionOn')
  })

  it('keeps descriptionOn as one status word, not a second paragraph', () => {
    const on = LIVE_COACH_COPY.settings.descriptionOn
    const off = LIVE_COACH_COPY.settings.description
    expect(on).toBe('On')
    expect(on).not.toBe(off)
    expect(on).not.toMatch(/[.!?,;:\r\n\u2014\u2013]/)
    expect(on.split(/\s+/)).toHaveLength(1)
    expect(on.length).toBeLessThanOrEqual(12)
    expect(off.includes(on)).toBe(false)
    expect(on.toLowerCase()).not.toContain('transcript')
    expect(on.toLowerCase()).not.toContain('company')
    expect(on.toLowerCase()).not.toContain('call')
    expect(sentences(on)).toEqual(['On'])
  })
})
