import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WHISPER_DEVICE_TIERS, type WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { WhisperDeviceModelCard, whisperDeviceProgressLine, whisperDeviceSpecsLine } from './WhisperDeviceModelCard'

afterEach(() => {
  vi.unstubAllGlobals()
})

function makeState(overrides: Partial<WhisperDeviceTierState> = {}): WhisperDeviceTierState {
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

describe('WhisperDeviceModelCard', () => {
  it('formats device specs and live download progress without em dashes', () => {
    const turboState = makeState()
    const specs = whisperDeviceSpecsLine(turboState)
    expect(specs).toBe('32 GB RAM · 10 cores -> Whisper Large v3 Turbo (1.04 GB)')
    expect(specs).not.toContain('\u2014')

    const progress = whisperDeviceProgressLine(
      makeState({
        status: 'downloading',
        ready: false,
        progress: 0.42,
        bytesDone: 435_000_000,
        bytesTotal: 1_036_613_791
      })
    )
    expect(progress).toBe('Downloading Whisper Large v3 Turbo: 42% (435 / 1037 MB)')
    expect(progress).not.toContain('\u2014')
  })

  it('renders cleanly as empty when engine is not whisper or bridge is absent', () => {
    vi.stubGlobal('window', { navigator: { platform: 'MacIntel' } })
    expect(renderToStaticMarkup(<WhisperDeviceModelCard engine="whisper" />)).toBe('')
    expect(renderToStaticMarkup(<WhisperDeviceModelCard engine="parakeet" />)).toBe('')
  })

  it('uses singular core label for 1-core environments and formats compact tier sizes', () => {
    const base = WHISPER_DEVICE_TIERS['whisper-base']
    const line = whisperDeviceSpecsLine(
      makeState({
        recommendedTierId: 'whisper-base',
        label: base.label,
        bytesTotal: base.totalBytes,
        ramGB: 8,
        cpuCores: 1
      })
    )
    expect(line).toBe('8 GB RAM · 1 core -> Whisper Base (161 MB)')
  })
})
