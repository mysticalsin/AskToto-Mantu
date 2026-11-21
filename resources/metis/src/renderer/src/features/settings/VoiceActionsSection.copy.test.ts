import { describe, expect, it } from 'vitest'
import { VOICE_ACTIONS_COPY } from './VoiceActionsSection'

describe('Voice actions copy', () => {
  it('the off state does not mention testing', () => {
    expect(VOICE_ACTIONS_COPY.preview).toBe('Off until you turn it on.')
  })
})
