import { describe, expect, it } from 'vitest'
import { VOICE_ACTIONS_COPY } from './VoiceActionsSection'

describe('Voice actions copy', () => {
  it('a paused shortcut is explained in one sentence with the way out, and uses no dash', () => {
    expect(VOICE_ACTIONS_COPY.paused.match(/\./g)).toHaveLength(1)
    expect(VOICE_ACTIONS_COPY.paused).not.toMatch(/[\u2013\u2014]/)
    expect(VOICE_ACTIONS_COPY.paused).toMatch(/sign in/)
  })

  it('the off state does not mention testing', () => {
    expect(VOICE_ACTIONS_COPY.preview).toBe('Off until you turn it on.')
  })

  it('names Speech to text in the unavailable notice with no dashes', () => {
    expect(VOICE_ACTIONS_COPY.unavailable).toBe("Speech to text isn't available on this computer yet.")
    expect(Object.values(VOICE_ACTIONS_COPY).join(' ')).not.toMatch(/[\u2013\u2014]/)
  })

  it('does not keep the toggle restatement or the start hint', () => {
    expect(VOICE_ACTIONS_COPY).not.toHaveProperty('toggleDesc')
    expect(VOICE_ACTIONS_COPY).not.toHaveProperty('conversationStartHint')
    expect(Object.values(VOICE_ACTIONS_COPY).join(' ')).not.toMatch(/Starts or stops listening/)
    expect(Object.values(VOICE_ACTIONS_COPY).join(' ')).not.toMatch(/Starting here opens/)
  })
})
