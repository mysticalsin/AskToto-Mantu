import { afterEach, describe, expect, it, vi } from 'vitest'
import { COHERE_DEVICE_TIERS, type CohereDeviceState } from '@shared/cohere-device-tier'
import { WHISPER_DEVICE_TIERS, type WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { CohereDeviceModelCard } from './CohereDeviceModelCard'
import { WhisperDeviceModelCard } from './WhisperDeviceModelCard'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

let mounted: Mounted<{ engine: 'parakeet' | 'whisper' | 'apple' | 'cohere' }> | null = null

afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.unstubAllGlobals()
})

const COHERE_IDLE: CohereDeviceState = {
  status: 'idle',
  eligible: true,
  recommended: true,
  ready: false,
  available: true,
  recommendedTierId: 'cohere-transcribe-2-nano',
  installedTierId: null,
  activeTierId: null,
  label: 'Cohere Transcribe 2 Nano',
  bytesTotal: COHERE_DEVICE_TIERS['cohere-transcribe-2-nano'].totalBytes,
  bytesDone: 0,
  progress: 0,
  ramGB: 36,
  cpuCores: 14,
  threads: 4,
  userRemoved: false,
  reason: 'High-spec device'
}

const WHISPER_IDLE: WhisperDeviceTierState = {
  status: 'idle',
  ready: false,
  available: true,
  recommendedTierId: 'whisper-turbo',
  installedTierId: null,
  activeTierId: null,
  label: WHISPER_DEVICE_TIERS['whisper-turbo'].label,
  bytesTotal: WHISPER_DEVICE_TIERS['whisper-turbo'].totalBytes,
  bytesDone: 0,
  progress: 0,
  ramGB: 32,
  cpuCores: 10,
  userRemoved: false
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('Device speech model cards live progress polling and event sync', () => {
  it('CohereDeviceModelCard polls while install is in flight and dispatches metis:speech-tier-changed', async () => {
    let resolveInstall!: (value: { ok: boolean; state: { cohere: CohereDeviceState } }) => void
    let pollCount = 0
    const dispatched: string[] = []
    const whisperTierState = vi.fn(async () => {
      pollCount += 1
      if (pollCount === 1) return { cohere: COHERE_IDLE }
      return {
        cohere: {
          ...COHERE_IDLE,
          status: 'downloading' as const,
          bytesDone: 180_000_000,
          progress: 0.29
        }
      }
    })
    const whisperTierInstall = vi.fn(
      () =>
        new Promise<{ ok: boolean; state: { cohere: CohereDeviceState } }>((resolve) => {
          resolveInstall = resolve
        })
    )
    vi.stubGlobal('window', {
      toto: { whisperTierState, whisperTierInstall, whisperTierRemove: vi.fn() },
      dispatchEvent: (event: Event) => {
        dispatched.push(event.type)
        return true
      }
    })

    mounted = mountComponent(CohereDeviceModelCard, { engine: 'cohere' })
    await mounted.settle()
    expect(whisperTierInstall).toHaveBeenCalledTimes(1)

    await wait(220)
    await mounted.settle()
    expect(whisperTierState.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(mounted.text()).toContain('29%')
    const progressbar = mounted.one((el) => el.props.role === 'progressbar', 'cohere progressbar')
    expect(progressbar.props['aria-valuenow']).toBe(29)

    resolveInstall({ ok: true, state: { cohere: { ...COHERE_IDLE, status: 'ready', ready: true, progress: 1 } } })
    await mounted.settle()
    expect(dispatched).toContain('metis:speech-tier-changed')
  })

  it('WhisperDeviceModelCard polls while install is in flight and dispatches metis:speech-tier-changed', async () => {
    let resolveInstall!: (value: { ok: boolean; state: WhisperDeviceTierState }) => void
    let pollCount = 0
    const dispatched: string[] = []
    const whisperTierState = vi.fn(async () => {
      pollCount += 1
      if (pollCount === 1) return WHISPER_IDLE
      return {
        ...WHISPER_IDLE,
        status: 'downloading' as const,
        progress: 0.42,
        bytesDone: 435_000_000
      }
    })
    const whisperTierInstall = vi.fn(
      () =>
        new Promise<{ ok: boolean; state: WhisperDeviceTierState }>((resolve) => {
          resolveInstall = resolve
        })
    )
    vi.stubGlobal('window', {
      navigator: { platform: 'MacIntel' },
      toto: { whisperTierState, whisperTierInstall, whisperTierRemove: vi.fn() },
      dispatchEvent: (event: Event) => {
        dispatched.push(event.type)
        return true
      }
    })

    mounted = mountComponent(WhisperDeviceModelCard, { engine: 'whisper' })
    await mounted.settle()
    expect(whisperTierInstall).toHaveBeenCalledTimes(1)

    await wait(220)
    await mounted.settle()
    expect(whisperTierState.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(mounted.text()).toContain('42%')
    const progressbar = mounted.one((el) => el.props.role === 'progressbar', 'whisper progressbar')
    expect(progressbar.props['aria-valuenow']).toBe(42)

    resolveInstall({ ok: true, state: { ...WHISPER_IDLE, status: 'ready', ready: true, progress: 1 } })
    await mounted.settle()
    expect(dispatched).toContain('metis:speech-tier-changed')
  })
})
