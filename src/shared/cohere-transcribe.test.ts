import { describe, expect, it } from 'vitest'
import {
  COHERE_SUPPORTED_LANGUAGES,
  COHERE_TRANSCRIBE_2_NANO_SPEC,
  COHERE_TRANSCRIBE_MODEL_ID,
  cohereIsoLanguageCode,
  cohereTranscribeFileUrl,
  evaluateCohereHardware
} from './cohere-transcribe'

describe('cohere-transcribe', () => {
  it('pins all 5 Sporer int8 ONNX files with exact 40-char commit, byte total, and SHA-256 hashes', () => {
    expect(COHERE_TRANSCRIBE_2_NANO_SPEC.id).toBe(COHERE_TRANSCRIBE_MODEL_ID)
    expect(COHERE_TRANSCRIBE_2_NANO_SPEC.license).toBe('Apache-2.0')
    expect(COHERE_TRANSCRIBE_2_NANO_SPEC.revision).toMatch(/^[0-9a-f]{40}$/)
    expect(COHERE_TRANSCRIBE_2_NANO_SPEC.files).toHaveLength(5)
    expect(COHERE_TRANSCRIBE_2_NANO_SPEC.totalBytes).toBe(517_940_087)
    for (const file of COHERE_TRANSCRIBE_2_NANO_SPEC.files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(file.bytes).toBeGreaterThan(0)
      expect(cohereTranscribeFileUrl(COHERE_TRANSCRIBE_2_NANO_SPEC, file)).toBe(
        `https://huggingface.co/${COHERE_TRANSCRIBE_2_NANO_SPEC.repo}/resolve/${COHERE_TRANSCRIBE_2_NANO_SPEC.revision}/${file.filename}`
      )
    }
  })

  it('maps Settings language names and BCP-47 tags to Cohere supported ISO codes with en fallback', () => {
    expect(COHERE_SUPPORTED_LANGUAGES).toHaveLength(14)
    expect(cohereIsoLanguageCode('English')).toBe('en')
    expect(cohereIsoLanguageCode('French')).toBe('fr')
    expect(cohereIsoLanguageCode('fr-CA')).toBe('fr')
    expect(cohereIsoLanguageCode('Spanish')).toBe('es')
    expect(cohereIsoLanguageCode('German')).toBe('de')
    expect(cohereIsoLanguageCode('Japanese')).toBe('ja')
    expect(cohereIsoLanguageCode('auto')).toBe('en')
    expect(cohereIsoLanguageCode('')).toBe('en')
    expect(cohereIsoLanguageCode('Swahili')).toBe('en')
  })

  it('evaluates device RAM eligibility cleanly', () => {
    const ok = evaluateCohereHardware({
      totalMemoryBytes: 8 * 1024 ** 3,
      cpuCores: 4
    })
    expect(ok.eligible).toBe(true)

    const low = evaluateCohereHardware({
      totalMemoryBytes: 4 * 1024 ** 3,
      cpuCores: 2
    })
    expect(low.eligible).toBe(false)
  })
})
