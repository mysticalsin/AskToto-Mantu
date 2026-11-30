import { describe, expect, it } from 'vitest'
import { speechSlotPatch } from '@shared/speech-slot'
import { resolveListenEngine } from './listen-startup-policy'

describe('speech slot and listen', () => {
  it('cloud is the listen engine and local is Parakeet, on either platform', () => {
    const cloud = speechSlotPatch('cloud')
    expect(resolveListenEngine({ brokerSpeech: cloud.brokerSpeech, asrEngine: 'whisper' })).toBe('cloud')
    const local = speechSlotPatch('local')
    if (!('asrEngine' in local)) throw new Error('local patch dropped the on-device engine')
    expect(resolveListenEngine({ brokerSpeech: local.brokerSpeech, asrEngine: local.asrEngine })).toBe('parakeet')
    expect(resolveListenEngine({ brokerSpeech: local.brokerSpeech, asrEngine: 'apple' })).toBe('apple')
  })
})
