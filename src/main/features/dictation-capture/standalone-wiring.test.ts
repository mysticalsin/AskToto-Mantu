import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US', getPath: () => '/tmp', isPackaged: false },
  globalShortcut: { register: vi.fn(), unregister: vi.fn() },
  systemPreferences: { getMediaAccessStatus: vi.fn(() => 'granted'), askForMediaAccess: vi.fn(async () => true) }
}))
vi.mock('../../logger', () => ({
  mainLog: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  auditLog: vi.fn(),
  setAuditActor: vi.fn()
}))

import {
  shouldWarmParakeetForDictation,
  transcribeStandaloneDictation,
  type StandaloneDictationSpeechDeps
} from './standalone-wiring'

function makeDeps(overrides: Partial<StandaloneDictationSpeechDeps> = {}): StandaloneDictationSpeechDeps {
  return {
    getSettings: () => ({ asrEngine: 'parakeet', asrLanguage: 'auto' }),
    getOsLocale: () => 'en-US',
    bestInstalledCohereTier: vi.fn(async () => null),
    bestInstalledWhisperTier: vi.fn(async () => null),
    parakeetModelReady: vi.fn(async () => true),
    cohereSherpaTranscribe: vi.fn(async () => 'cohere text'),
    whisperSherpaTranscribe: vi.fn(async () => 'whisper text'),
    parakeetTranscribe: vi.fn(async () => 'parakeet text'),
    ...overrides
  }
}

describe('standalone dictation speech routing', () => {
  it('routes to TinyASR, and to Whisper when TinyASR fails', async () => {
    const whisperFiles = { encoder: '/w/enc', decoder: '/w/dec', tokens: '/w/tok' }
    const tinyAsrTranscribe = vi.fn(async () => 'tinyasr text')
    const deps = makeDeps({
      getSettings: () => ({ asrEngine: 'tinyasr', asrLanguage: 'auto' }),
      installedTinyAsr: async () => ({}),
      tinyAsrTranscribe,
      bestInstalledWhisperTier: vi.fn(async () => ({ files: whisperFiles }))
    })
    expect(await shouldWarmParakeetForDictation(deps)).toBe(false)

    const samples = new Float32Array(1600).fill(0.1)
    expect(await transcribeStandaloneDictation(samples, deps)).toBe('tinyasr text')
    expect(tinyAsrTranscribe).toHaveBeenCalledWith(samples, { priority: 'dictation', side: 'you', language: 'auto' })

    tinyAsrTranscribe.mockRejectedValueOnce(new Error('the speech library failed'))
    expect(await transcribeStandaloneDictation(samples, deps)).toBe('whisper text')
  })

  it('routes to Cohere Transcribe 2 and skips Parakeet prewarm when Cohere is selected and installed', async () => {
    const cohereFiles = { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' }
    const deps = makeDeps({
      getSettings: () => ({ asrEngine: 'cohere', asrLanguage: 'fr' }),
      bestInstalledCohereTier: vi.fn(async () => ({ files: cohereFiles }))
    })
    expect(await shouldWarmParakeetForDictation(deps)).toBe(false)
    expect(deps.parakeetModelReady).not.toHaveBeenCalled()

    const samples = new Float32Array(1600).fill(0.1)
    expect(await transcribeStandaloneDictation(samples, deps)).toBe('cohere text')
    expect(deps.cohereSherpaTranscribe).toHaveBeenCalledWith(samples, cohereFiles, {
      priority: 'dictation',
      language: 'fr'
    })
    expect(deps.parakeetTranscribe).not.toHaveBeenCalled()
  })

  it('routes to Whisper and skips Parakeet prewarm when Whisper is selected and installed (protects 4 GB Windows)', async () => {
    const whisperFiles = { encoder: '/w/enc', decoder: '/w/dec', tokens: '/w/tok' }
    const deps = makeDeps({
      getSettings: () => ({ asrEngine: 'whisper', asrLanguage: 'auto' }),
      bestInstalledWhisperTier: vi.fn(async () => ({ files: whisperFiles }))
    })
    expect(await shouldWarmParakeetForDictation(deps)).toBe(false)
    expect(deps.parakeetModelReady).not.toHaveBeenCalled()

    const samples = new Float32Array(1600).fill(0.1)
    expect(await transcribeStandaloneDictation(samples, deps)).toBe('whisper text')
    expect(deps.whisperSherpaTranscribe).toHaveBeenCalledWith(samples, whisperFiles, {
      priority: 'dictation'
    })
    expect(deps.parakeetTranscribe).not.toHaveBeenCalled()
  })

  it('falls back to Parakeet with French OS locale hint when selected Whisper or Cohere tier is not installed', async () => {
    const deps = makeDeps({
      getSettings: () => ({ asrEngine: 'whisper', asrLanguage: 'auto' }),
      getOsLocale: () => 'fr-FR'
    })
    expect(await shouldWarmParakeetForDictation(deps)).toBe(true)

    const samples = new Float32Array(1600).fill(0.1)
    expect(await transcribeStandaloneDictation(samples, deps)).toBe('parakeet text')
    expect(deps.parakeetTranscribe).toHaveBeenCalledWith(samples, {
      priority: 'dictation',
      language: 'fr'
    })
  })
})

describe('the selected engine and the dictation language', () => {
  const samples = new Float32Array(1600).fill(0.1)

  it('dictates with Apple Speech when it is selected and available, loading no Parakeet', async () => {
    const appleSpeechTranscribe = vi.fn(async () => 'apple text')
    const deps = makeDeps({
      getSettings: () => ({ asrEngine: 'apple', asrLanguage: 'French' }),
      appleSpeechAvailable: () => true,
      appleSpeechTranscribe
    })
    expect(await shouldWarmParakeetForDictation(deps)).toBe(false)
    expect(await transcribeStandaloneDictation(samples, deps)).toBe('apple text')
    expect(appleSpeechTranscribe).toHaveBeenCalledWith(samples, 'fr-FR')
    expect(deps.parakeetTranscribe).not.toHaveBeenCalled()
  })

  const failingApple = (over: Partial<StandaloneDictationSpeechDeps> = {}): StandaloneDictationSpeechDeps =>
    makeDeps({
      getSettings: () => ({ asrEngine: 'apple', asrLanguage: 'auto' }),
      appleSpeechAvailable: () => true,
      appleSpeechTranscribe: vi.fn(async () => {
        throw new Error('not authorized')
      }),
      ...over
    })

  it('uses a ready model when Apple Speech fails', async () => {
    expect(await transcribeStandaloneDictation(samples, failingApple())).toBe('parakeet text')
    const files = { encoder: '/e', decoder: '/d', tokens: '/t' }
    const whisperOnly = failingApple({
      parakeetModelReady: vi.fn(async () => false),
      bestInstalledWhisperTier: vi.fn(async () => ({ files }))
    })
    expect(await transcribeStandaloneDictation(samples, whisperOnly)).toBe('whisper text')
  })

  it('reports the Apple Speech failure when no model is ready, and keeps silence as silence', async () => {
    const none = failingApple({ parakeetModelReady: vi.fn(async () => false) })
    await expect(transcribeStandaloneDictation(samples, none)).rejects.toThrow('not authorized')
    expect(none.parakeetTranscribe).not.toHaveBeenCalled()
    const silent = failingApple({ appleSpeechTranscribe: vi.fn(async () => '') })
    expect(await transcribeStandaloneDictation(samples, silent)).toBe('')
    expect(silent.parakeetTranscribe).not.toHaveBeenCalled()
  })

  it.each(['whisper', 'cohere'] as const)('keeps the dictation language over the meeting one on %s', async (engine) => {
    const files = { encoder: '/e', decoder: '/d', tokens: '/t' }
    const deps = makeDeps({
      getSettings: () => ({ asrEngine: engine, asrLanguage: 'French' }),
      bestInstalledCohereTier: vi.fn(async () => ({ files })),
      bestInstalledWhisperTier: vi.fn(async () => ({ files }))
    })
    await transcribeStandaloneDictation(samples, deps, 'es')
    const decode = engine === 'cohere' ? deps.cohereSherpaTranscribe : deps.whisperSherpaTranscribe
    expect(decode).toHaveBeenCalledWith(samples, files, { priority: 'dictation', language: 'es' })
  })
})
