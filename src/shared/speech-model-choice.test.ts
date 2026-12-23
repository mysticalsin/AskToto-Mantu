import { describe, expect, it } from 'vitest'
import { PARAKEET_TDT_V3_INT8 } from '../main/features/components/speech-pack/manifest'
import { COHERE_DEVICE_TIERS } from './cohere-device-tier'
import { WHISPER_DEVICE_TIERS } from './whisper-device-tier'
import { SPEECH_MODELS, type SpeechModelRow } from './speech-model-table'
import { chooseSpeechModel, speechModelProblems, type SpeechPcFacts } from './speech-model-choice'

const GIB = 1024 ** 3
const pc = (ramGB: number, cores: number, freeGB = ramGB / 2, diskGB = 40): SpeechPcFacts => ({
  totalMemoryBytes: ramGB * GIB,
  availableMemoryBytes: freeGB * GIB,
  cpuCores: cores,
  freeDiskBytes: diskGB * GIB
})
const pick = (facts: SpeechPcFacts, language = 'auto', extra = {}) =>
  chooseSpeechModel({ pc: facts, language, ...extra }).model?.id
const row = (id: string): SpeechModelRow => SPEECH_MODELS.find((model) => model.id === id)!

describe('speech model table', () => {
  it('states the same download size as the pinned manifests', () => {
    for (const tier of Object.values(WHISPER_DEVICE_TIERS)) expect(row(tier.id).downloadBytes).toBe(tier.totalBytes)
    const cohere = COHERE_DEVICE_TIERS['cohere-transcribe-2-nano']
    expect(row(cohere.id).downloadBytes).toBe(cohere.totalBytes)
    const parakeet = PARAKEET_TDT_V3_INT8.files.reduce((sum, file) => sum + file.bytes, 0)
    expect(row('parakeet-v3').downloadBytes).toBe(parakeet)
  })

  it('covers English and French in every row', () => {
    for (const model of SPEECH_MODELS) {
      if (model.languages !== 'all') expect(model.languages).toEqual(expect.arrayContaining(['en', 'fr']))
    }
  })
})

describe('chooseSpeechModel', () => {
  it('gives a weak PC the live model, also at 8 GB and 4 cores', () => {
    expect(pick(pc(4, 2))).toBe('whisper-base')
    expect(pick(pc(8, 4))).toBe('whisper-base')
    expect(chooseSpeechModel({ pc: pc(8, 4), language: 'auto' }).weak).toBe(true)
  })

  it('gives a capable PC Parakeet', () => {
    expect(pick(pc(16, 8))).toBe('parakeet-v3')
    expect(pick(pc(64, 24))).toBe('parakeet-v3')
    expect(chooseSpeechModel({ pc: pc(16, 8), language: 'French' }).weak).toBe(false)
  })

  it('never picks a model that cannot detect the language when the language is automatic', () => {
    expect(speechModelProblems(row('cohere-transcribe-2-nano'), { pc: pc(16, 8), language: 'auto' })).toContain(
      'language-detection'
    )
    expect(pick(pc(8, 4), 'French')).toBe('cohere-transcribe-2-nano')
  })

  it('leaves Parakeet for a language it does not cover', () => {
    expect(pick(pc(16, 8), 'Japanese')).toBe('whisper-turbo')
  })

  it('does not choose a model the disk or the free memory cannot take', () => {
    expect(speechModelProblems(row('parakeet-v3'), { pc: pc(16, 8, 8, 0.5), language: 'auto' })).toContain('disk')
    expect(pick(pc(16, 8, 8, 0.5))).toBe('whisper-base')
    expect(speechModelProblems(row('whisper-turbo'), { pc: pc(16, 8, 1), language: 'auto' })).toContain('free-memory')
  })

  it('still answers with the smallest model when nothing fits', () => {
    expect(pick(pc(4, 2, 0.2, 0.01))).toBe('whisper-base')
  })

  it('steps down when the measured speed says the model falls behind', () => {
    const speed = { modelId: 'parakeet-v3' as const, realTimeFactor: 0.9 }
    // Turbo is the bigger model, so it cannot be faster than the one that falls behind.
    expect(pick(pc(16, 8), 'auto', { speed })).toBe('whisper-small')
    expect(speechModelProblems(row('parakeet-v3'), { pc: pc(16, 8), language: 'auto', speed })).toContain('slow')
  })

  it('carries one measured speed to the models whose cost in the table is known', () => {
    const table = SPEECH_MODELS.map((model) => (model.id === 'parakeet-v3' ? { ...model, costVsBase: 4 } : model))
    const speed = { modelId: 'whisper-base' as const, realTimeFactor: 0.2 }
    expect(pick(pc(16, 8), 'auto', { speed, table })).toBe('whisper-small')
    expect(
      speechModelProblems(table.find((m) => m.id === 'parakeet-v3')!, { pc: pc(16, 8), language: 'auto', speed, table })
    ).toContain('slow')
  })

  it('keeps an organization engine lock and a cloud-only profile', () => {
    expect(pick(pc(16, 8), 'auto', { lockedEngine: 'whisper' })).toBe('whisper-turbo')
    expect(pick(pc(8, 4), 'auto', { lockedEngine: 'cohere' })).toBe('cohere-transcribe-2-nano')
    expect(pick(pc(16, 8), 'auto', { lockedEngine: 'apple' })).toBeUndefined()
    expect(pick(pc(16, 8), 'auto', { cloudOnly: true })).toBeUndefined()
  })
})
