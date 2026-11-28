import { describe, expect, it } from 'vitest'
import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'
import { voiceReasonCopy } from '@shared/voice/voice-turn'
import { NO_AUDIO_DEVICE_NOTE } from '../../lib/listen-tool-hint'
import { spotlightRefUnavailableMessage } from '@shared/quick-actions'
import { shortcutRunNote, unsetDealShortcutNote, unsetScreenShortcutNote } from './Shortcuts'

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

  it('names why a chord cannot finish when this computer cannot hear or read', () => {
    const blocked = { readerOff: true, devices: { input: 0, output: 0 }, audioSource: 'both' as const }
    expect(shortcutRunNote('toggle-listen', blocked)).toBe(NO_AUDIO_DEVICE_NOTE)
    expect(shortcutRunNote('capture', blocked)).toBe(SCREEN_READER_ABSENT)
    expect(shortcutRunNote('factcheck', blocked)).toBe(SCREEN_READER_ABSENT)
    expect(shortcutRunNote('metis-command', blocked)).toBe(voiceReasonCopy('device_missing'))
    expect(shortcutRunNote('explain', blocked)).toBe(SCREEN_READER_ABSENT)
    expect(shortcutRunNote('whatnext', blocked)).toBe(SCREEN_READER_ABSENT)
    expect(shortcutRunNote('settings', blocked)).toBeNull()
    expect(unsetDealShortcutNote('spotlight-ref', false, false)).toBe(spotlightRefUnavailableMessage())
    expect(unsetDealShortcutNote('spotlight-ref', true, false)).toBeNull()
    expect(unsetDealShortcutNote('explain', false, false)).toBeNull()
    expect(shortcutRunNote('spotlight-ref', { ...blocked, dustReady: false })).toBe(spotlightRefUnavailableMessage())
    expect(shortcutRunNote('toggle-listen', { ...blocked, devices: null })).toBeNull()
    expect(shortcutRunNote('factcheck', { ...blocked, readerOff: false })).toBeNull()
  })
})
