import { describe, expect, it } from 'vitest'
import { liveTranslationHelp } from './LiveTranslationRow'

describe('live translation help', () => {
  it('does not offer a translation when there is no microphone', () => {
    expect(liveTranslationHelp(true)).toBe('No microphone was found, so there is no line to translate.')
    expect(liveTranslationHelp(false)).toBe(
      'Show a translation under each line. The original line is never changed.'
    )
  })
})
