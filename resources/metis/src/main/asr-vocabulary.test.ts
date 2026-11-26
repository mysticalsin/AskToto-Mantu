import { afterEach, describe, expect, it, vi } from 'vitest'

const onDevice = vi.hoisted(() => ({
  requireAuth: vi.fn(() => false),
  getSettings: vi.fn(() => ({ asrEntityBias: false, asrCorrections: [] as { to?: string }[] })),
  loadEntityDisplayNames: vi.fn(async () => ({ names: [] as string[] }))
}))

vi.mock('./auth', () => ({ requireAuth: () => onDevice.requireAuth() }))
vi.mock('./store', () => ({ getSettings: () => onDevice.getSettings() }))
vi.mock('./brain/store', () => ({
  loadEntityDisplayNames: () => onDevice.loadEntityDisplayNames()
}))

import { clearAsrVocabularyProviders, registerAsrVocabularyProvider, resolveAsrVocabulary } from './asr-vocabulary'

describe('main ASR vocabulary provider registry', () => {
  afterEach(() => {
    clearAsrVocabularyProviders()
    onDevice.requireAuth.mockReset().mockReturnValue(false)
    onDevice.getSettings.mockReset().mockReturnValue({ asrEntityBias: false, asrCorrections: [] })
    onDevice.loadEntityDisplayNames.mockReset().mockResolvedValue({ names: [] })
  })

  it('returns empty when no provider is registered and no explicit terms are supplied', async () => {
    await expect(resolveAsrVocabulary()).resolves.toEqual([])
  })

  it('merges sync and async read-only providers with explicit terms and deduplicates cleanly', async () => {
    const offA = registerAsrVocabularyProvider('brain', {
      getTerms: () => ['Marie Dupont', 'metis', 'Mantu']
    })
    registerAsrVocabularyProvider('dictionary', {
      getTerms: async () => ['Métis', 'Contoso', 'Northwind Cloud']
    })

    const merged = await resolveAsrVocabulary(['Fabrikam Portal', 'mantu'])
    expect(merged).toEqual(['Marie Dupont', 'Métis', 'Mantu', 'Contoso', 'Northwind Cloud', 'Fabrikam Portal'])

    offA()
    const afterUnregister = await resolveAsrVocabulary()
    expect(afterUnregister).toEqual(['Métis', 'Contoso', 'Northwind Cloud'])
  })

  it('isolates a failing provider so transcription still gets terms from healthy providers', async () => {
    registerAsrVocabularyProvider('broken', {
      getTerms: vi.fn(async () => {
        throw new Error('store unavailable')
      })
    })
    registerAsrVocabularyProvider('healthy', {
      getTerms: () => ['Tailspinergy', 'Woodgrove']
    })

    await expect(resolveAsrVocabulary()).resolves.toEqual(['Tailspinergy', 'Woodgrove'])
  })
})
