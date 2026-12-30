import { describe, expect, it } from 'vitest'
import { buildSpeechHardwareDefaults } from './SpeechModelCatalog'

/** "Use device default" must lead to the model Métis itself picks, never to a second one. */
describe('the device default engine follows the automatic choice', () => {
  const of = (ramGB: number, cpuCores: number, locale: string, windows = true): string =>
    buildSpeechHardwareDefaults({ ramGB, cpuCores, locale, windows }).recommendedEngine

  it('is TinyASR on 2 cores and 4 GB for English or French, also on a Mac, else Whisper', () => {
    expect(of(4, 2, 'en-US')).toBe('tinyasr')
    expect(of(4, 2, 'fr-FR', false)).toBe('tinyasr')
    expect(of(4, 2, 'es-ES')).toBe('whisper')
  })

  it('is Cohere on 4 cores and 8 GB for English or French, else Whisper', () => {
    expect(of(8, 4, 'en-US')).toBe('cohere')
    expect(of(8, 4, 'fr-CA')).toBe('cohere')
    expect(of(8, 4, 'es-ES')).toBe('whisper')
  })

  it('is Parakeet from 6 cores and 16 GB', () => {
    expect(of(16, 8, 'en-US')).toBe('parakeet')
    expect(of(36, 14, 'en-US', false)).toBe('parakeet')
  })

  it('names that model in the summary line', () => {
    const line = buildSpeechHardwareDefaults({ ramGB: 16, cpuCores: 8, locale: 'en-US', windows: true }).summaryLine
    expect(line).toContain('Parakeet v3')
  })
})
