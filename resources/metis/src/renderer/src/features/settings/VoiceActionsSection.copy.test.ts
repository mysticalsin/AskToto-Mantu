import { describe, expect, it } from 'vitest'
import { VOICE_ACTIONS_COPY, voiceLatchDesc } from './VoiceActionsSection'

describe('Voice actions copy', () => {
  it('a paused shortcut is explained in one sentence with the way out, and uses no dash', () => {
    expect(VOICE_ACTIONS_COPY.paused.match(/\./g)).toHaveLength(1)
    expect(VOICE_ACTIONS_COPY.paused).not.toMatch(/[\u2013\u2014]/)
    expect(VOICE_ACTIONS_COPY.paused).toMatch(/sign in/)
  })

  it('the off state does not mention testing', () => {
    expect(VOICE_ACTIONS_COPY.preview).toBe('Off until you turn it on.')
  })

  it('the double-press row only tells you to press the shortcut when it can hear', () => {
    expect(voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: false, on: true })).toBe(
      VOICE_ACTIONS_COPY.latchDesc
    )
    expect(voiceLatchDesc({ managed: false, noMic: true, shortcutUnavailable: true, on: true })).toBe(
      'No microphone was found, so this cannot keep listening.'
    )
    expect(voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: true, on: true })).toMatch(
      /not available on this computer/
    )
    expect(voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: false, on: false })).toMatch(
      /Turn on Use voice actions/
    )
    expect(voiceLatchDesc({ managed: true, noMic: true, shortcutUnavailable: true, on: false })).toBeUndefined()
    for (const text of [
      voiceLatchDesc({ managed: false, noMic: true, shortcutUnavailable: false, on: true }),
      voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: true, on: true }),
      voiceLatchDesc({ managed: false, noMic: false, shortcutUnavailable: false, on: false })
    ]) {
      expect(text).not.toMatch(/Press the shortcut twice/)
      expect(text).not.toMatch(/[\u2013\u2014]/)
    }
  })

  it('does not keep the toggle restatement or the start hint', () => {
    expect(VOICE_ACTIONS_COPY).not.toHaveProperty('toggleDesc')
    expect(VOICE_ACTIONS_COPY).not.toHaveProperty('conversationStartHint')
    expect(Object.values(VOICE_ACTIONS_COPY).join(' ')).not.toMatch(/Starts or stops listening/)
    expect(Object.values(VOICE_ACTIONS_COPY).join(' ')).not.toMatch(/Starting here opens/)
  })
})
