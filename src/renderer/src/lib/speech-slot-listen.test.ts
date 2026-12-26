import { describe, expect, it } from 'vitest'
import { speechSlotPatch } from '@shared/speech-slot'
import { resolveListenEngine } from './listen-startup-policy'

describe('speech slot and listen', () => {
  // Local used to mean Parakeet; it now means the engine the computer already has.
  it('cloud is the listen engine and local is the stored engine, on either platform', () => {
    const cloud = speechSlotPatch('cloud')
    expect(resolveListenEngine({ brokerSpeech: cloud.brokerSpeech, asrEngine: 'whisper' })).toBe('cloud')
    const local = speechSlotPatch('local')
    expect(resolveListenEngine({ brokerSpeech: local.brokerSpeech, asrEngine: 'whisper' })).toBe('whisper')
    expect(resolveListenEngine({ brokerSpeech: local.brokerSpeech, asrEngine: 'apple' })).toBe('apple')
  })
})
