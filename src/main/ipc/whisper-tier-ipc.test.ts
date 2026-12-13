import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { WHISPER_DEVICE_TIERS } from '@shared/whisper-device-tier'
import { registerWhisperTierIpc, type WhisperTierIpcDependencies } from './whisper-tier-ipc'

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

    const removed = await h.handlers.get(IPC.whisperTierRemove)!({})
    expect(removed).toMatchObject({ ok: true })
    expect(h.removeModels).toHaveBeenCalledTimes(1)
  })

  it('routes Cohere Transcribe 2 Nano state, install, remove, and live audio decode when selected', async () => {
    const cohereState = {
      status: 'ready' as const,
      ready: true,
      available: true,
      selected: true,
      label: 'Cohere Transcribe 2 Nano',
      bytesTotal: 517_940_087,
      bytesDone: 517_940_087,
      progress: 1,
      ramGB: 36,
      cpuCores: 14,
      userRemoved: false
    }
    const installCohere = vi.fn(async () => ({
      spec: {} as never,
      files: { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' }
    }))
    const removeCohere = vi.fn(async () => undefined)
    const getInstalledCohere = vi.fn(async () => ({
      spec: {} as never,
      files: { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' }
    }))
    const cohereSherpaTranscribe = vi.fn(async () => 'Bonjour de Cohere')

    const h = setupIpc({
      getCohereState: vi.fn(async () => cohereState),
      installCohere,
      removeCohere,
      getInstalledCohere,
      cohereSherpaTranscribe,
      getSettings: () => ({
        asrLanguage: 'French',
        asrLocalModel: 'cohere-transcribe-2-nano',
        speakerId: { enabled: true }
      })
    })

    const state = await h.handlers.get(IPC.whisperTierState)!({})
    expect(state).toMatchObject({ cohere: { ready: true, selected: true, label: 'Cohere Transcribe 2 Nano' } })

    const installed = await h.handlers.get(IPC.whisperTierInstall)!({}, { target: 'cohere' })
    expect(installed).toMatchObject({ ok: true })
    expect(installCohere).toHaveBeenCalledTimes(1)

    const samples = new Float32Array(1600).fill(0.1)
    const feedRes = await h.handlers.get(IPC.whisperSherpaFeed)!({}, { samples, speaker: 'you', startedAt: 1000 })
    expect(cohereSherpaTranscribe).toHaveBeenCalledWith(
      samples,
      { encoder: '/c/enc', decoder: '/c/dec', tokens: '/c/tok' },
      { language: 'French' }
    )
    expect(h.whisperSherpaTranscribe).not.toHaveBeenCalled()
    expect(feedRes).toEqual({ text: 'Bonjour de Cohere' })

    const removed = await h.handlers.get(IPC.whisperTierRemove)!({}, { target: 'cohere' })
    expect(removed).toMatchObject({ ok: true })
    expect(removeCohere).toHaveBeenCalledTimes(1)
  })
})
