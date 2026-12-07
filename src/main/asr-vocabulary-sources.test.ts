import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installDictationMemory } from './features/dictation/dictation-memory-registry'
import { clearAsrVocabularyProviders, registerAsrVocabularyProvider, resolveAsrVocabulary } from './asr-vocabulary'
import {
  collectLocalAsrVocabulary,
  registerDefaultAsrVocabularySources,
  type AsrVocabularySettings,
  type AsrVocabularySourceDeps
} from './asr-vocabulary-sources'

const onDevice = vi.hoisted(() => ({
  requireAuth: vi.fn(() => false),
  getSettings: vi.fn(() => ({ asrEntityBias: false as boolean | undefined, asrCorrections: [] as { to?: string }[] })),
  loadEntityDisplayNames: vi.fn(async () => ({ names: [] as string[] }))
}))

vi.mock('./auth', () => ({ requireAuth: () => onDevice.requireAuth() }))
vi.mock('./store', () => ({ getSettings: () => onDevice.getSettings() }))
vi.mock('./brain/store', () => ({
  loadEntityDisplayNames: () => onDevice.loadEntityDisplayNames()
}))

function deps(overrides: Partial<AsrVocabularySourceDeps> = {}): AsrVocabularySourceDeps {
  return {
    requireAuth: () => true,
    getSettings: () => ({
      asrEntityBias: true,
      asrCorrections: [
        { from: 'kontoso', to: 'Contoso' },
        { from: 'blank', to: ' ' }
      ]
    }),
    readBrainNames: async () => ['Fabrikam', 'Contoso'],
    ...overrides
  }
}

describe('on-device ASR vocabulary sources', () => {
  afterEach(() => {
    clearAsrVocabularyProviders()
    installDictationMemory(null)
    vi.restoreAllMocks()
    onDevice.requireAuth.mockReset().mockReturnValue(false)
    onDevice.getSettings.mockReset().mockReturnValue({ asrEntityBias: false, asrCorrections: [] })
    onDevice.loadEntityDisplayNames.mockReset().mockResolvedValue({ names: [] })
  })

  it('surfaces corrections and brain names when signed in', async () => {
    const readBrainNames = vi.fn(async () => ['Fabrikam', 'Contoso'])
    const terms = await collectLocalAsrVocabulary(deps({ readBrainNames }))
    expect(terms).toEqual(['Contoso', 'Fabrikam'])
    expect(readBrainNames).toHaveBeenCalledTimes(1)
  })

  it('reads dictation preferred spellings from the installed memory and ignores a settings dictionary', async () => {
    installDictationMemory({
      dictionaryList: async () => ({
        status: 'ok',
        entries: [{ preferred: 'Northwind' }, { preferred: ' ' }, { heard: 'skip' }]
      })
    } as never)
    const terms = await collectLocalAsrVocabulary(
      deps({
        readBrainNames: async () => [],
        getSettings: () =>
          ({
            asrEntityBias: true,
            asrCorrections: [{ to: 'Contoso' }],
            voiceActions: { dictation: { dictionary: ['ShouldNotAppear'] } }
          }) as AsrVocabularySettings
      })
    )
    expect(terms).toEqual(['Contoso', 'Northwind'])
    expect(terms).not.toContain('ShouldNotAppear')
  })

  it('returns nothing when signed out, even if bias and terms are present', async () => {
    const readBrainNames = vi.fn(async () => ['Fabrikam'])
    const terms = await collectLocalAsrVocabulary(deps({ requireAuth: () => false, readBrainNames }))
    expect(terms).toEqual([])
    expect(readBrainNames).not.toHaveBeenCalled()
  })

  it('returns nothing when settings cannot be read, and keeps corrections if brain names fail', async () => {
    const brokenSettings = deps({
      getSettings: () => {
        throw new Error('settings')
      }
    })
    await expect(collectLocalAsrVocabulary(brokenSettings)).resolves.toEqual([])
    const readBrainNames = vi.fn(async () => {
      throw new Error('brain')
    })
    await expect(collectLocalAsrVocabulary(deps({ readBrainNames }))).resolves.toEqual(['Contoso'])
  })

  it('returns nothing when entity bias is off', async () => {
    const readBrainNames = vi.fn(async () => ['Fabrikam'])
    const terms = await collectLocalAsrVocabulary(
      deps({
        readBrainNames,
        getSettings: () => ({
          asrEntityBias: false,
          asrCorrections: [{ from: 'kontoso', to: 'Contoso' }]
        })
      })
    )
    expect(terms).toEqual([])
    expect(readBrainNames).not.toHaveBeenCalled()
  })

  it('never writes, logs, or opens a network connection', async () => {
    const fileName = ['asr-vocabulary-sources', 'ts'].join('.')
    const source = readFileSync(new URL(`./${fileName}`, import.meta.url), 'utf8')
    const forbidden = new RegExp(
      '\\bfetch\\(|\\bconsole\\.|\\bmainLog\\b|\\bauditLog\\b|' +
        '\\bwriteFile|\\bappendFile|\\bmkdir|\\bhttp\\.request\\b|\\brequire\\s*\\('
    )
    expect(source).not.toMatch(forbidden)
    expect(source).toMatch(/from '\.\/auth'/)
    expect(source).toMatch(/from '\.\/store'/)
    expect(source).toMatch(/from '\.\/brain\/store'/)
    expect(source).not.toMatch(/process\.versions\?\.electron/)
    expect(source).not.toMatch(/voiceActions/)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    await collectLocalAsrVocabulary(deps())
    expect(log).not.toHaveBeenCalled()
    expect(info).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('registers once and resolveAsrVocabulary returns the on-device terms', async () => {
    const source = deps()
    registerDefaultAsrVocabularySources(registerAsrVocabularyProvider, source)
    registerDefaultAsrVocabularySources(registerAsrVocabularyProvider, source)
    await expect(resolveAsrVocabulary()).resolves.toEqual(['Contoso', 'Fabrikam'])
  })

  it('resolves on-device terms with no injected provider, even if another provider is registered', async () => {
    onDevice.requireAuth.mockReturnValue(true)
    onDevice.getSettings.mockReturnValue({
      asrEntityBias: true,
      asrCorrections: [{ to: 'Contoso' }]
    })
    onDevice.loadEntityDisplayNames.mockResolvedValue({ names: ['Fabrikam'] })
    registerAsrVocabularyProvider('caller', { getTerms: () => ['Woodgrove'] })
    await expect(resolveAsrVocabulary()).resolves.toEqual(['Woodgrove', 'Contoso', 'Fabrikam'])
  })
})
