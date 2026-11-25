import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearAsrVocabularyProviders,
  registerAsrVocabularyProvider,
  resolveAsrVocabulary
} from './asr-vocabulary'

describe('main ASR vocabulary provider registry', () => {
  afterEach(() => {
    clearAsrVocabularyProviders()
  })

  it('returns empty when no provider is registered and no explicit terms are supplied', async () => {
    await expect(resolveAsrVocabulary()).resolves.toEqual([])
  })

  it('merges sync and async read-only providers with explicit terms and deduplicates cleanly', async () => {
    const offA = registerAsrVocabularyProvider('brain', {
      getTerms: () => ['Marie Dupont', 'metis', 'Mantu']
    })
    registerAsrVocabularyProvider('dictionary', {
      getTerms: async () => ['Métis', 'Petrobras', 'Azure DevOps']
    })

    const merged = await resolveAsrVocabulary(['SharePoint', 'mantu'])
    expect(merged).toEqual(['Marie Dupont', 'Métis', 'Mantu', 'Petrobras', 'Azure DevOps', 'SharePoint'])

    offA()
    const afterUnregister = await resolveAsrVocabulary()
    expect(afterUnregister).toEqual(['Métis', 'Petrobras', 'Azure DevOps'])
  })

  it('isolates a failing provider so transcription still gets terms from healthy providers', async () => {
    registerAsrVocabularyProvider('broken', {
      getTerms: vi.fn(async () => {
        throw new Error('store unavailable')
      })
    })
    registerAsrVocabularyProvider('healthy', {
      getTerms: () => ['TotalEnergies', 'LATAM']
    })

    await expect(resolveAsrVocabulary()).resolves.toEqual(['TotalEnergies', 'LATAM'])
  })
})
