import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { WHISPER_DEVICE_TIERS } from '@shared/whisper-device-tier'
import { noteRecording } from '../features/live-coach/recording-session'
import { registerWhisperTierIpc, speechModelsChanged, type WhisperTierIpcDependencies } from './whisper-tier-ipc'

function setupIpc(overrides: Partial<WhisperTierIpcDependencies> = {}) {
  const handlers = new Map<string, (e: unknown, payload?: unknown) => Promise<unknown>>()
  const assertMainWindow = vi.fn()
  const requireAuth = vi.fn(() => true)
  const takeHotPath = vi.fn(() => true)
  const whisperSherpaTranscribe = vi.fn(async () => 'Hello world')
  const labelThemAudio = vi.fn(async () => ({ name: 'Speaker 1', displayName: 'Alice' }))
  const observeOperatorAudio = vi.fn(async () => undefined)
  const installRecommendedTier = vi.fn(async () => ({
    tier: WHISPER_DEVICE_TIERS['whisper-turbo'],
    files: { encoder: '/m/enc', decoder: '/m/dec', tokens: '/m/tok' }
  }))
  const removeModels = vi.fn(async () => undefined)
  const getTierState = vi.fn(async () => ({
    status: 'ready' as const,
    ready: true,
    available: true,
    recommendedTierId: 'whisper-turbo' as const,
    installedTierId: 'whisper-turbo' as const,
    activeTierId: 'whisper-turbo' as const,
    label: 'Whisper Large v3 Turbo',
    bytesTotal: WHISPER_DEVICE_TIERS['whisper-turbo'].totalBytes,
    bytesDone: WHISPER_DEVICE_TIERS['whisper-turbo'].totalBytes,
    progress: 1,
    ramGB: 32,
    cpuCores: 10,
    userRemoved: false
  }))
  const bestInstalledTier = vi.fn(async () => ({
    tier: WHISPER_DEVICE_TIERS['whisper-turbo'],
    files: { encoder: '/m/enc', decoder: '/m/dec', tokens: '/m/tok' }
  }))

  registerWhisperTierIpc({
    ipcMain: {
      handle: (channel, listener) => {
        handlers.set(channel, listener as (e: unknown, payload?: unknown) => Promise<unknown>)
      }
    },
    assertMainWindow,
    requireAuth,
    takeHotPath,
    getTierState,
    installRecommendedTier,
    removeModels,
    bestInstalledTier,
    whisperSherpaTranscribe,
    getSettings: () => ({ asrLanguage: 'auto', speakerId: { enabled: true } }),
    captureLiveSpeakerKey: () => 'session-1',
    labelThemAudio,
    observeOperatorAudio,
    ...overrides
  })

  return {
    handlers,
    assertMainWindow,
    requireAuth,
    takeHotPath,
    whisperSherpaTranscribe,
    labelThemAudio,
    observeOperatorAudio,
    installRecommendedTier,
    removeModels
  }
}

describe('whisper-tier-ipc', () => {
  it('enforces assertMainWindow, requireAuth, hot-path guard, and PCM length cap on whisperSherpaFeed', async () => {
    const h = setupIpc()
    const feed = h.handlers.get(IPC.whisperSherpaFeed)!
    expect(feed).toBeDefined()

    // Oversized PCM rejected cleanly.
    const huge = new Float32Array(16_000 * 30 + 1)
    expect(await feed({}, { samples: huge, speaker: 'you' })).toBe('')
    expect(h.whisperSherpaTranscribe).not.toHaveBeenCalled()

    // Unauthenticated rejected.
    h.requireAuth.mockReturnValueOnce(false)
    expect(await feed({}, { samples: new Float32Array(1600), speaker: 'you' })).toBe('')
    expect(h.whisperSherpaTranscribe).not.toHaveBeenCalled()

    // Hot-path overflow dropped.
    h.takeHotPath.mockReturnValueOnce(false)
    expect(await feed({}, { samples: new Float32Array(1600), speaker: 'you' })).toBe('')
    expect(h.whisperSherpaTranscribe).not.toHaveBeenCalled()
  })

  it('fails a window it has no model for, so the speech is counted as lost and not as silence', async () => {
    const h = setupIpc({ bestInstalledTier: vi.fn(async () => null) })
    const feed = h.handlers.get(IPC.whisperSherpaFeed)!
    await expect(feed({}, { samples: new Float32Array(1600).fill(0.1), speaker: 'you' })).rejects.toThrow(
      'speech model'
    )
  })

  // An objection or the end of a meeting ends a decode that is still running.
  it('answers a cancelled decode of an ended meeting with no words, not with an error', async () => {
    noteRecording(true, 0, 1)
    noteRecording(false)
    const ended = Object.assign(new Error('Parakeet processing was cancelled.'), { name: 'ParakeetCancelledError' })
    const h = setupIpc({
      whisperSherpaTranscribe: vi.fn(async () => {
        throw ended
      })
    })
    const feed = h.handlers.get(IPC.whisperSherpaFeed)!
    const window = { samples: new Float32Array(1600).fill(0.1), speaker: 'you', startedAt: 1 }
    await expect(feed({}, window)).resolves.toEqual({ text: '' })
  })

  // The window that loads the model has no words and no meeting time; the end of a meeting cancels it.
  it('answers a cancelled model load with no words', async () => {
    const h = setupIpc({
      whisperSherpaTranscribe: vi.fn(async () => {
        throw Object.assign(new Error('Parakeet processing was cancelled.'), { name: 'ParakeetCancelledError' })
      })
    })
    const feed = h.handlers.get(IPC.whisperSherpaFeed)!
    const window = { samples: new Float32Array(0), speaker: 'you', partial: true }
    await expect(feed({}, window)).resolves.toEqual({ text: '' })
  })

  it('loads the newly chosen model on the next window after the models changed', async () => {
    let size = 'base'
    const h = setupIpc({
      bestInstalledTier: vi.fn(async () => ({
        tier: WHISPER_DEVICE_TIERS['whisper-base'],
        files: { encoder: `/${size}/enc`, decoder: `/${size}/dec`, tokens: `/${size}/tok` }
      }))
    })
    const feed = h.handlers.get(IPC.whisperSherpaFeed)!
    const samples = new Float32Array(1600).fill(0.1)
    await feed({}, { samples, speaker: 'you' })
    size = 'small'
    speechModelsChanged()
    await feed({}, { samples, speaker: 'you' })
    expect(h.whisperSherpaTranscribe).toHaveBeenLastCalledWith(
      samples,
      { encoder: '/small/enc', decoder: '/small/dec', tokens: '/small/tok' },
      { language: 'auto' }
    )
  })

  it('transcribes THEM audio with speaker labeling and suppresses operator echo bleed', async () => {
    const h = setupIpc()
    const feed = h.handlers.get(IPC.whisperSherpaFeed)!
    const samples = new Float32Array(1600).fill(0.1)

    const labeled = await feed({}, { samples, speaker: 'them', startedAt: 1000, language: 'French' })
    expect(h.whisperSherpaTranscribe).toHaveBeenCalledWith(
      samples,
      { encoder: '/m/enc', decoder: '/m/dec', tokens: '/m/tok' },
      { language: 'French' }
    )
    expect(labeled).toEqual({ text: 'Hello world', name: 'Alice', cluster: 'Speaker 1' })

    // Echo defense returns empty text + echo: true.
    h.labelThemAudio.mockResolvedValueOnce({ echo: true } as unknown as { name: string; displayName: string })
    const echoed = await feed({}, { samples, speaker: 'them', startedAt: 1000 })
    expect(echoed).toEqual({ text: '', echo: true })

    // Operator ('you') audio triggers observeOperatorAudio.
    const youRes = await feed({}, { samples, speaker: 'you', startedAt: 1000 })
    expect(youRes).toEqual({ text: 'Hello world' })
    expect(h.observeOperatorAudio).toHaveBeenCalledWith(samples, 'session-1')
  })

  it('exposes tier state, install, and remove behind assertMainWindow and requireAuth', async () => {
    const h = setupIpc()
    const state = await h.handlers.get(IPC.whisperTierState)!({})
    expect(state).toMatchObject({ status: 'ready', recommendedTierId: 'whisper-turbo' })

    const installed = await h.handlers.get(IPC.whisperTierInstall)!({})
    expect(installed).toMatchObject({ ok: true })
    expect(h.installRecommendedTier).toHaveBeenCalledTimes(1)
    expect(h.installRecommendedTier).toHaveBeenLastCalledWith(false)
    await h.handlers.get(IPC.whisperTierInstall)!({}, { automatic: true })
    expect(h.installRecommendedTier).toHaveBeenLastCalledWith(true)

    const removed = await h.handlers.get(IPC.whisperTierRemove)!({})
    expect(removed).toMatchObject({ ok: true })
    expect(h.removeModels).toHaveBeenCalledTimes(1)
  })

  it('blocks whisperSherpaFeed and cohereSherpaFeed under CLOUD_ONLY enterprise profile', async () => {
    const cohereSherpaTranscribe = vi.fn(async () => 'Cohere hello')
    const bestInstalledCohere = vi.fn(async () => ({
      tier: { id: 'cohere-transcribe-2-nano' } as never,
      files: { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' }
    }))
    const h = setupIpc({
      getSettings: () => ({
        asrLanguage: 'auto',
        speakerId: { enabled: true },
        enterpriseLive: { managed: true, inferenceMode: 'cloud-only', summaryOnly: false }
      }),
      bestInstalledCohere,
      cohereSherpaTranscribe
    })
    const samples = new Float32Array(1600).fill(0.1)
    expect(await h.handlers.get(IPC.whisperSherpaFeed)!({}, { samples, speaker: 'you' })).toBe('')
    expect(await h.handlers.get(IPC.cohereSherpaFeed)!({}, { samples, speaker: 'you' })).toBe('')
    expect(h.whisperSherpaTranscribe).not.toHaveBeenCalled()
    expect(cohereSherpaTranscribe).not.toHaveBeenCalled()
    expect(bestInstalledCohere).not.toHaveBeenCalled()
  })

  it('keeps an explicit session asrLanguage pin over an auto payload on cohereSherpaFeed and whisperSherpaFeed', async () => {
    const cohereSherpaTranscribe = vi.fn(async () => 'Bonjour')
    const bestInstalledCohere = vi.fn(async () => ({
      tier: { id: 'cohere-transcribe-2-nano' } as never,
      files: { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' }
    }))
    const pinned = setupIpc({
      getSettings: () => ({ asrLanguage: 'fr', speakerId: { enabled: false } }),
      bestInstalledCohere,
      cohereSherpaTranscribe
    })
    const samples = new Float32Array(1600).fill(0.1)
    await pinned.handlers.get(IPC.cohereSherpaFeed)!({}, { samples, speaker: 'you', language: 'auto' })
    expect(cohereSherpaTranscribe).toHaveBeenCalledWith(
      samples,
      { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' },
      { language: 'fr' }
    )
    await pinned.handlers.get(IPC.whisperSherpaFeed)!({}, { samples, speaker: 'you', language: 'auto' })
    expect(pinned.whisperSherpaTranscribe).toHaveBeenCalledWith(
      samples,
      { encoder: '/m/enc', decoder: '/m/dec', tokens: '/m/tok' },
      { language: 'fr' }
    )

    const autoCohere = vi.fn(async () => 'Hallo')
    const autoMode = setupIpc({
      getSettings: () => ({ asrLanguage: 'auto', speakerId: { enabled: false } }),
      bestInstalledCohere,
      cohereSherpaTranscribe: autoCohere
    })
    await autoMode.handlers.get(IPC.cohereSherpaFeed)!({}, { samples, speaker: 'you', language: 'de' })
    expect(autoCohere).toHaveBeenCalledWith(
      samples,
      { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' },
      { language: 'de' }
    )
    await autoMode.handlers.get(IPC.whisperSherpaFeed)!({}, { samples, speaker: 'you', language: 'de' })
    expect(autoMode.whisperSherpaTranscribe).toHaveBeenCalledWith(
      samples,
      { encoder: '/m/enc', decoder: '/m/dec', tokens: '/m/tok' },
      { language: 'de' }
    )
  })
})

describe('the TinyASR feed', () => {
  const event = {}
  const window = (): Float32Array => new Float32Array(16_000).fill(0.1)

  it('passes the meeting language and the side of the call, never the page locale hint', async () => {
    const tinyAsrTranscribe = vi.fn(async () => 'bonjour')
    const h = setupIpc({ tinyAsrTranscribe })
    const answer = await h.handlers.get(IPC.tinyAsrFeed)!(event, {
      samples: window(),
      speaker: 'you',
      partial: true,
      language: 'French'
    })
    expect(answer).toEqual({ text: 'bonjour' })
    expect(tinyAsrTranscribe).toHaveBeenCalledWith(expect.any(Float32Array), {
      language: 'auto',
      side: 'you',
      partial: true
    })
  })

  it('rejects, never answers silence, when TinyASR cannot run the window', async () => {
    const h = setupIpc({
      tinyAsrTranscribe: vi.fn(async () => {
        throw new Error('No installed speech model can decode this window.')
      })
    })
    await expect(h.handlers.get(IPC.tinyAsrFeed)!(event, { samples: window(), speaker: 'them' })).rejects.toThrow()
  })

  it('decodes nothing under a company profile that allows no speech on the device', async () => {
    const tinyAsrTranscribe = vi.fn(async () => 'bonjour')
    const h = setupIpc({
      tinyAsrTranscribe,
      getSettings: () => ({
        asrLanguage: 'auto',
        enterpriseLive: { managed: true, inferenceMode: 'cloud-only', summaryOnly: false }
      })
    })
    expect(await h.handlers.get(IPC.tinyAsrFeed)!(event, { samples: window(), speaker: 'them' })).toBe('')
    expect(tinyAsrTranscribe).not.toHaveBeenCalled()
  })
})
