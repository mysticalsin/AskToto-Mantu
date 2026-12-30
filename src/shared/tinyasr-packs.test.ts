import { describe, expect, it } from 'vitest'
import { TINYASR_PACKS, tinyAsrCandidates, tinyAsrFilesFor } from './tinyasr-packs'

const names = (language: string, system: string) => tinyAsrFilesFor(language, system).map((file) => file.filename)

describe('TinyASR files', () => {
  it('pins every pack by size and SHA-256', () => {
    expect(TINYASR_PACKS).toHaveLength(38)
    for (const pack of TINYASR_PACKS) expect(pack.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('takes one language file and no detector for a fixed language', () => {
    expect(tinyAsrCandidates('French', 'en-US')).toEqual(['fr'])
    expect(names('French', 'en-US')).toEqual(['fr-de.tzf.gz', 'silero_vad.onnx.gz'])
    expect(names('Persian', 'en-US')).toEqual(['fa.tzf.gz', 'silero_vad.onnx.gz'])
  })

  it('hears Cantonese with the Cantonese file, not the Mandarin one', () => {
    expect(names('Cantonese', 'en-US')).toEqual(['yue.tzf.gz', 'silero_vad.onnx.gz'])
    expect(names('Chinese', 'en-US')).toEqual(['zh.tzf.gz', 'silero_vad.onnx.gz'])
  })

  it.each([
    ['en-US', ['en', 'fr'], ['en-es-it-pt.tzf.gz', 'fr-de.tzf.gz']],
    ['fr_CA', ['en', 'fr'], ['en-es-it-pt.tzf.gz', 'fr-de.tzf.gz']],
    ['pt-BR', ['en', 'fr', 'pt'], ['en-es-it-pt.tzf.gz', 'fr-de.tzf.gz']],
    ['nb-NO', ['en', 'fr', 'no'], ['en-es-it-pt.tzf.gz', 'fr-de.tzf.gz', 'nl-sv-no-da-is-af.tzf.gz']],
    ['', ['en', 'fr'], ['en-es-it-pt.tzf.gz', 'fr-de.tzf.gz']],
    ['sw-KE', ['en', 'fr'], ['en-es-it-pt.tzf.gz', 'fr-de.tzf.gz']]
  ])('listens for these languages on automatic with a %s computer', (system, languages, packs) => {
    expect(tinyAsrCandidates('auto', system)).toEqual(languages)
    expect(names('auto', system)).toEqual([...packs, 'silero_vad.onnx.gz', 'tinylid.bin.gz'])
  })

  it('downloads 70,291,291 bytes for automatic in English and French', () => {
    expect(tinyAsrFilesFor('auto', 'en').reduce((sum, file) => sum + file.bytes, 0)).toBe(70_291_291)
  })

  it('cannot do a language it does not know', () => {
    expect(tinyAsrCandidates('Swahili', 'en-US')).toEqual([])
    expect(tinyAsrFilesFor('Swahili', 'en-US')).toEqual([])
  })
})
