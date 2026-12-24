import { describe, expect, it } from 'vitest'
import { DEFAULT_BROKER_SPEECH_SETTINGS } from './broker-speech-settings'
import { resolveSpeechSlot, showApprovedSpeechRoutes, speechSlotPatch, speechSlotPatchForManaged } from './speech-slot'

const legacy = {
  brokerSpeech: DEFAULT_BROKER_SPEECH_SETTINGS,
  enterpriseLive: { managed: false, inferenceMode: 'legacy' as const, summaryOnly: false },
  cloudSttProvider: 'unconfigured' as const
}

describe('speech slot', () => {
  it('defaults to local and leaves a stored legacy cloud id on the device', () => {
    expect(resolveSpeechSlot(legacy)).toBe('local')
    expect(
      resolveSpeechSlot({
        brokerSpeech: { transport: 'legacy', engine: 'unconfigured' },
        cloudSttProvider: 'cloudflare-nova3'
      })
    ).toBe('local')
  })

  it('is cloud only for Nova-3 on the broker, and for a managed cloud-only profile', () => {
    expect(resolveSpeechSlot({ brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' } })).toBe('cloud')
    expect(resolveSpeechSlot({ brokerSpeech: { transport: 'broker-v1', engine: 'cloudflare-nova3' } })).toBe('local')
    expect(
      resolveSpeechSlot({
        brokerSpeech: DEFAULT_BROKER_SPEECH_SETTINGS,
        enterpriseLive: { managed: true, inferenceMode: 'cloud-only', summaryOnly: false }
      })
    ).toBe('cloud')
  })

  it('shows the approved-route list only for a cloud-only profile', () => {
    expect(showApprovedSpeechRoutes(legacy.enterpriseLive)).toBe(false)
    expect(showApprovedSpeechRoutes(undefined)).toBe(false)
    expect(showApprovedSpeechRoutes({ managed: true, inferenceMode: 'cloud-only', summaryOnly: false })).toBe(true)
  })

  it('treats a refused, empty, or half-configured broker as local', () => {
    expect(resolveSpeechSlot({ brokerSpeech: { transport: 'refused', engine: 'unconfigured' } })).toBe('local')
    expect(resolveSpeechSlot({ brokerSpeech: { transport: 'broker-v1', engine: 'unconfigured' } })).toBe('local')
    expect(resolveSpeechSlot({ brokerSpeech: null })).toBe('local')
    expect(resolveSpeechSlot({})).toBe('local')
    expect(resolveSpeechSlot({ brokerSpeech: { transport: 'broker-v1' } })).toBe('local')
  })

  it('cloud patch selects Nova-3 on the broker and carries no credential', () => {
    const patch = speechSlotPatch('cloud')
    expect(patch).toEqual({ brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' } })
    expect(JSON.stringify(patch)).not.toMatch(/api[_-]?key|token|secret|authorization/i)
  })

  // Local used to write Parakeet over the stored engine: a person's choice was lost, and a weak computer that was
  // given a small model ended up with one it does not have.
  it('local patch keeps the on-device engine and returns to the legacy transport', () => {
    expect(speechSlotPatch('local')).toEqual({
      brokerSpeech: { transport: 'legacy', engine: 'unconfigured' }
    })
  })

  it('rejects a slot value that is not local or cloud', () => {
    expect(() => speechSlotPatch('whisper' as 'local')).toThrow(/speech slot/)
  })

  it('writes no engine from the control and refuses a managed broker', () => {
    expect(speechSlotPatchForManaged('local', [])).toEqual({
      brokerSpeech: { transport: 'legacy', engine: 'unconfigured' }
    })
    expect(speechSlotPatchForManaged('cloud', ['asrEngine'])).toEqual({
      brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' }
    })
    expect(speechSlotPatchForManaged('local', ['brokerSpeech'])).toBeNull()
    expect(speechSlotPatchForManaged('cloud', ['brokerSpeech', 'asrEngine'])).toBeNull()
    expect(speechSlotPatchForManaged('whisper', [])).toBeNull()
    expect(speechSlotPatchForManaged('', [])).toBeNull()
    expect(speechSlotPatchForManaged(' local', [])).toBeNull()
    expect(speechSlotPatchForManaged('local', null)).not.toHaveProperty('asrEngine')
    expect(speechSlotPatchForManaged('local', undefined)).not.toHaveProperty('asrEngine')
  })

  it('decides a thousand slots with no network and without a visible stall', () => {
    const started = performance.now()
    for (let i = 0; i < 1000; i++) resolveSpeechSlot(legacy)
    expect(performance.now() - started).toBeLessThan(100)
  })
})
