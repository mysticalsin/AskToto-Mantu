import { describe, expect, it, vi } from 'vitest'
import { triggerPostInstallModelProvisioning } from './post-install-models'

describe('triggerPostInstallModelProvisioning', () => {
  it('triggers Cohere ASR, opted-in Local LLM, and both speaker models once after install', async () => {
    const installWhisper = vi.fn(async () => null)
    const installCohere = vi.fn(async () => null)
    const ensureLocalModel = vi.fn(async () => true)
    const ensureSpeakerEmbedding = vi.fn(async () => ({ ok: true }))
    const ensureSpeakerSegmentation = vi.fn(async () => ({ ok: true }))

    triggerPostInstallModelProvisioning({
      getSettings: () => ({
        asrEngine: 'cohere',
        localLlm: {
          enabled: true,
          modelId: 'superwhisper-s1-mini',
          useFor: { suggest: true, summary: true, vision: false },
          fallback: true
        }
      }),
      getAllowedProviders: () => null,
      installWhisper,
      installCohere,
      ensureLocalModel,
      ensureSpeakerEmbedding,
      ensureSpeakerSegmentation
    })

    await Promise.resolve()
    expect(installCohere).toHaveBeenCalledTimes(1)
    expect(installWhisper).not.toHaveBeenCalled()
    expect(ensureLocalModel).toHaveBeenCalledWith('superwhisper-s1-mini')
    expect(ensureSpeakerEmbedding).toHaveBeenCalledTimes(1)
    expect(ensureSpeakerSegmentation).toHaveBeenCalledTimes(1)
  })

  it('skips Local LLM when not enabled and triggers Whisper when Whisper is selected', async () => {
    const installWhisper = vi.fn(async () => null)
    const installCohere = vi.fn(async () => null)
    const ensureLocalModel = vi.fn(async () => true)
    const ensureSpeakerEmbedding = vi.fn(async () => ({ ok: true }))
    const ensureSpeakerSegmentation = vi.fn(async () => ({ ok: true }))

    triggerPostInstallModelProvisioning({
      getSettings: () => ({
        asrEngine: 'whisper',
        localLlm: {
          enabled: false,
          modelId: 'superwhisper-s1-mini',
          useFor: { suggest: true, summary: true, vision: false },
          fallback: true
        }
      }),
      getAllowedProviders: () => null,
      installWhisper,
      installCohere,
      ensureLocalModel,
      ensureSpeakerEmbedding,
      ensureSpeakerSegmentation
    })

    await Promise.resolve()
    expect(installWhisper).toHaveBeenCalledTimes(1)
    expect(installCohere).not.toHaveBeenCalled()
    expect(ensureLocalModel).not.toHaveBeenCalled()
    expect(ensureSpeakerEmbedding).toHaveBeenCalledTimes(1)
    expect(ensureSpeakerSegmentation).toHaveBeenCalledTimes(1)
  })
})
