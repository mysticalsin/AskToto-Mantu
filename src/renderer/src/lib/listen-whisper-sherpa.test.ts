import { afterEach, describe, expect, it, vi } from 'vitest'
import { WHISPER_DEVICE_TIERS, type WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { bootWhisperSherpaSession, dispatchWhisperSherpaWindow } from './listen-whisper-sherpa'

afterEach(() => {
  vi.unstubAllGlobals()
})

function readyTierState(overrides: Partial<WhisperDeviceTierState> = {}): WhisperDeviceTierState {
  const turbo = WHISPER_DEVICE_TIERS['whisper-turbo']
  return {
    status: 'ready',
    ready: true,
    available: true,
    recommendedTierId: 'whisper-turbo',
    installedTierId: 'whisper-turbo',
    activeTierId: 'whisper-turbo',
    label: turbo.label,
    bytesTotal: turbo.totalBytes,
    bytesDone: turbo.totalBytes,
    progress: 1,
    ramGB: 32,
    cpuCores: 10,
    userRemoved: false,
    ...overrides
  }
}

describe('listen-whisper-sherpa', () => {
  it('installs the recommended tier when not yet ready, reports ready status, and pumps queued audio', async () => {
    const ready = readyTierState()
    const idle = readyTierState({
      status: 'idle',
      ready: false,
      installedTierId: null,
      activeTierId: null,
      progress: 0
    })
    const whisperTierState = vi.fn(async () => idle)
    const whisperTierInstall = vi.fn(async () => ({ ok: true, state: ready }))
    vi.stubGlobal('window', {
      toto: { whisperTierState, whisperTierInstall, whisperSherpaFeed: vi.fn() }
    })

    const setReadyNow = vi.fn()
    const onLoading = vi.fn()
    const onReady = vi.fn()
    const onFail = vi.fn()
    const pump = vi.fn()

    await bootWhisperSherpaSession({
      language: 'French',
      isOpen: () => true,
      setReadyNow,
      onLoading,
      onReady,
      onFail,
      pump
    })

    expect(whisperTierInstall).toHaveBeenCalledTimes(1)
    expect(whisperTierInstall).toHaveBeenCalledWith({ automatic: true })
    expect(setReadyNow).toHaveBeenLastCalledWith(true)
    expect(onReady).toHaveBeenCalledWith({
      engine: 'whisper',
      model: 'whisper-large-v3-turbo',
      languageMode: 'explicit',
      language: 'French',
      requestedLanguage: 'French'
    })
    expect(onFail).not.toHaveBeenCalled()
    expect(pump).toHaveBeenCalledTimes(1)
  })

  it('dispatches live windows over whisperSherpaFeed and drops echoed THEM audio', async () => {
    const audio = new Float32Array(1600).fill(0.1)
    const whisperSherpaFeed = vi.fn(async () => ({ text: 'Bonjour', name: 'Alice' }))
    vi.stubGlobal('window', { toto: { whisperSherpaFeed } })

    const clearProvisional = vi.fn()
    const dropProvisionalSpeaker = vi.fn()
    const commitLine = vi.fn(() => 100)
    const setBusy = vi.fn()
    const pump = vi.fn()

    dispatchWhisperSherpaWindow({
      audio,
      speaker: 'them',
      startedAt: 42,
      partial: false,
      language: 'auto',
      jobEpoch: 1,
      currentEpoch: () => 1,
      clearProvisional,
      dropProvisionalSpeaker,
      commitLine,
      setBusy,
      pump
    })

    await vi.waitFor(() => expect(pump).toHaveBeenCalledTimes(1))
    expect(whisperSherpaFeed).toHaveBeenCalledWith(audio, 'them', 42, false, 'auto')
    expect(commitLine).toHaveBeenCalledWith('Bonjour', 'them', 'Alice', false)
    expect(dropProvisionalSpeaker).not.toHaveBeenCalled()
    expect(setBusy).toHaveBeenCalledWith(false)

    // Echo defense path.
    whisperSherpaFeed.mockResolvedValueOnce({ text: '', echo: true } as unknown as { text: string; name: string })
    commitLine.mockClear()
    pump.mockClear()
    dispatchWhisperSherpaWindow({
      audio,
      speaker: 'them',
      startedAt: 43,
      partial: false,
      language: 'auto',
      jobEpoch: 1,
      currentEpoch: () => 1,
      clearProvisional,
      dropProvisionalSpeaker,
      commitLine,
      setBusy,
      pump
    })
    await vi.waitFor(() => expect(pump).toHaveBeenCalledTimes(1))
    expect(dropProvisionalSpeaker).toHaveBeenCalledWith('them')
    expect(commitLine).not.toHaveBeenCalled()
  })

  it('clears provisional placeholder on early-return guard and invokes settleWarming on result', async () => {
    const audio = new Float32Array(1600).fill(0.1)
    vi.stubGlobal('window', { toto: {} })

    const clearProvisional = vi.fn()
    const setBusy = vi.fn()
    const pump = vi.fn()
    dispatchWhisperSherpaWindow({
      audio,
      speaker: 'them',
      language: 'auto',
      jobEpoch: 1,
      currentEpoch: () => 1,
      clearProvisional,
      dropProvisionalSpeaker: vi.fn(),
      commitLine: vi.fn(() => 100),
      setBusy,
      pump
    })
    expect(clearProvisional).toHaveBeenCalledTimes(1)
    expect(setBusy).toHaveBeenCalledWith(false)

    const feedRes = { text: 'Warming line', name: 'Identifying speaker...' }
    vi.stubGlobal('window', { toto: { whisperSherpaFeed: vi.fn(async () => feedRes) } })
    const settleWarming = vi.fn()
    dispatchWhisperSherpaWindow({
      audio,
      speaker: 'them',
      language: 'auto',
      jobEpoch: 1,
      currentEpoch: () => 1,
      clearProvisional,
      dropProvisionalSpeaker: vi.fn(),
      commitLine: vi.fn(() => 777),
      settleWarming,
      setBusy,
      pump
    })
    await vi.waitFor(() => expect(pump).toHaveBeenCalledTimes(1))
    expect(settleWarming).toHaveBeenCalledWith(777, 'Identifying speaker...', false, feedRes)
  })
})
