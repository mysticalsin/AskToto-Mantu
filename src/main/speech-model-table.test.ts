import { describe, expect, it } from 'vitest'
import { COHERE_DEVICE_TIERS } from '@shared/cohere-device-tier'
import { SPEECH_MODELS, type SpeechModelRow } from '@shared/speech-model-table'
import { WHISPER_DEVICE_TIERS } from '@shared/whisper-device-tier'
import { PARAKEET_TDT_V3_INT8 } from './features/components/speech-pack/manifest'

const row = (id: string): SpeechModelRow => SPEECH_MODELS.find((model) => model.id === id)!

describe('speech model table against the pinned manifests', () => {
  it('states the same download size as the pinned manifests', () => {
    for (const tier of Object.values(WHISPER_DEVICE_TIERS)) expect(row(tier.id).downloadBytes).toBe(tier.totalBytes)
    const cohere = COHERE_DEVICE_TIERS['cohere-transcribe-2-nano']
    expect(row(cohere.id).downloadBytes).toBe(cohere.totalBytes)
    const parakeet = PARAKEET_TDT_V3_INT8.files.reduce((sum, file) => sum + file.bytes, 0)
    expect(row('parakeet-v3').downloadBytes).toBe(parakeet)
  })
})
