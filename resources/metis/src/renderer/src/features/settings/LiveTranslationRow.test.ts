import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { liveTranslationHelp } from './LiveTranslationRow'

describe('live translation help', () => {
  it('does not offer a translation when there is no microphone', () => {
    expect(liveTranslationHelp(true)).toBe('No microphone was found, so there is no line to translate.')
    const row = readFileSync(new URL('./LiveTranslationRow.tsx', import.meta.url), 'utf8')
    expect(row).toMatch(/\{noMic !== false \? null : \(/)
    expect(liveTranslationHelp(null)).toBe('Checking whether a microphone is connected.')
    expect(liveTranslationHelp(null)).not.toContain('translation under each line')
    expect(liveTranslationHelp(false)).toBe(
      'Show a translation under each line. The original line is never changed.'
    )
  })
})
