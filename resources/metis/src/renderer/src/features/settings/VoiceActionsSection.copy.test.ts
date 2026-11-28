import { describe, expect, it } from 'vitest'
import {
  VOICE_ACTIONS_COPY,
  showDoublePressLatch,
  showVoiceHoldChord,
  voiceActionsIntro,
  voiceConversationReason,
  voiceLatchDesc,
  voiceShortcutListNote
} from './VoiceActionsSection'

describe('Voice actions copy', () => {
  it('a paused shortcut is explained in one sentence with the way out, and uses no dash', () => {
    expect(VOICE_ACTIONS_COPY.paused.match(/\./g)).toHaveLength(1)
    expect(VOICE_ACTIONS_COPY.paused).not.toMatch(/[\u2013\u2014]/)
    expect(VOICE_ACTIONS_COPY.paused).toMatch(/sign in/)
  })

  it('does not offer hold to talk before the microphone check finishes', () => {
    const text = voiceActionsIntro({ noMic: null, shortcutUnavailable: false })
    expect(text).toBe('Checking whether a microphone is connected.')
    expect(text).not.toContain('Hold the shortcut')
    expect(voiceActionsIntro({ noMic: true, shortcutUnavailable: false })).toBe(
      'No microphone was found, so voice actions cannot hear you.'
    )
    expect(voiceActionsIntro({ noMic: false, shortcutUnavailable: false })).toBe(VOICE_ACTIONS_COPY.desc)
  })

  it('the off state does not mention testing', () => {
    expect(VOICE_ACTIONS_COPY.preview).toBe('Off until you turn it on.')
  })

  it('the double-press row only tells you to press the shortcut when it can hear', () => {
    expect(voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: false, on: true })).toBe(
      VOICE_ACTIONS_COPY.latchDesc
    )
    expect(voiceLatchDesc({ managed: false, noMic: true, shortcutUnavailable: true, on: true })).toBeUndefined()
    expect(voiceLatchDesc({ managed: false, noMic: true, shortcutUnavailable: false, on: true })).toBeUndefined()
    expect(voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: true, on: true })).toBeUndefined()
    expect(showDoublePressLatch({ noMic: true, shortcutUnavailable: false })).toBe(false)
    expect(showDoublePressLatch({ noMic: false, shortcutUnavailable: true })).toBe(false)
    expect(showDoublePressLatch({ noMic: false, shortcutUnavailable: false })).toBe(true)
    expect(showVoiceHoldChord({ noMic: true, shortcutUnavailable: false })).toBe(false)
    expect(showVoiceHoldChord({ noMic: false, shortcutUnavailable: true })).toBe(false)
    expect(showVoiceHoldChord({ noMic: false, shortcutUnavailable: false })).toBe(true)
    expect(voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: false, on: false })).toMatch(
      /Turn on Use voice actions/
    )
    expect(voiceLatchDesc({ managed: true, noMic: true, shortcutUnavailable: true, on: false })).toBeUndefined()
    for (const text of [
      voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: false, on: false })
    ]) {
      expect(text).not.toMatch(/Press the shortcut twice/)
      expect(text).not.toMatch(/[\u2013\u2014]/)
    }
  })

  it('the keyboard list does not point at a chord Speech has hidden', () => {
    expect(voiceShortcutListNote({ noMic: null, shortcut: 'running' })).toBe(
      'Checking whether a microphone is connected.'
    )
    expect(voiceShortcutListNote({ noMic: null, shortcut: null })).not.toBeNull()
    expect(voiceShortcutListNote({ noMic: false, shortcut: 'running' })).toBeNull()
    expect(voiceShortcutListNote({ noMic: false, shortcut: null })).toBeNull()
    expect(voiceShortcutListNote({ noMic: true, shortcut: 'unavailable' })).toBe(VOICE_ACTIONS_COPY.unavailable)
    expect(voiceShortcutListNote({ noMic: true, shortcut: 'running' })).toBe(
      'No microphone was found, so voice actions cannot hear you.'
    )
  })

  it('does not add a microphone sentence when the card already says hold to talk is unavailable (LISTEN-AC-19)', () => {
    expect(
      voiceConversationReason({
        managed: false,
        cloudOnly: false,
        noMic: true,
        shortcutUnavailable: true,
        on: true,
        conversationEnabled: false
      })
    ).toBeNull()
    expect(VOICE_ACTIONS_COPY.unavailable).toBe("Hold to talk isn't available on this computer yet.")
  })

  it('does not keep the toggle restatement or the start hint', () => {
    expect(VOICE_ACTIONS_COPY).not.toHaveProperty('toggleDesc')
    expect(VOICE_ACTIONS_COPY).not.toHaveProperty('conversationStartHint')
    expect(Object.values(VOICE_ACTIONS_COPY).join(' ')).not.toMatch(/Starts or stops listening/)
    expect(Object.values(VOICE_ACTIONS_COPY).join(' ')).not.toMatch(/Starting here opens/)
  })
})
