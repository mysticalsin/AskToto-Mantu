import { describe, expect, it } from 'vitest'
import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'
import { unsetScreenShortcutNote } from './Shortcuts'

describe('unset screen shortcut', () => {
  it('does not invite a Summarize screen binding when the reader is off and nothing is saved', () => {
    expect(unsetScreenShortcutNote('summarize', true, false)).toBe(SCREEN_READER_ABSENT)
  })

  it('keeps a saved binding and every other shortcut editable', () => {
    expect(unsetScreenShortcutNote('summarize', true, true)).toBeNull()
    expect(unsetScreenShortcutNote('summarize', false, false)).toBeNull()
    expect(unsetScreenShortcutNote('capture', true, false)).toBeNull()
    expect(unsetScreenShortcutNote('explain', true, false)).toBeNull()
  })
})
