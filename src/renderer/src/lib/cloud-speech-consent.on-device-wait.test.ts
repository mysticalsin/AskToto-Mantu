/**
 * First-run Listen on a lean install: Parakeet is the default engine and its model downloads after install. A start
 * while the model is on its way says how far it is in plain words, opens no microphone, and starts by itself once the
 * model is ready. Nothing here shows a refusal code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Slot = { current: unknown }
const host = vi.hoisted(() => {
  let slots: Slot[] = []
  let cursor = 0
  const slot = <T>(initial: T): { current: T } => {
    const i = cursor++
    if (!slots[i]) slots[i] = { current: initial }
    return slots[i] as { current: T }
  }
  return {
    useRef: slot,
    useState<T>(initial: T): [T, (value: T | ((previous: T) => T)) => void] {
      const state = slot(initial)
      return [
        state.current,
        (value) => {
          state.current = typeof value === 'function' ? (value as (previous: T) => T)(state.current) : value
        }
      ]
    },
    useCallback: <T>(fn: T) => fn,
    beginRender(): void {
      cursor = 0
    },
    reset(): void {
      slots = []
      cursor = 0
    }
  }
})
vi.mock('react', () => ({
  useRef: <T>(initial: T) => host.useRef(initial),
  useState: <T>(initial: T) => host.useState(initial),
  useCallback: <T>(fn: T) => host.useCallback(fn)
}))

const { useCloudSpeechConsent, primeOnDeviceSpeech, resetOnDeviceSpeechForTests } = await import(
  './cloud-speech-consent'
)

const PARAKEET = 'asr.parakeet-tdt-0.6b-v3-int8'
const onDeviceSettings = {
  brokerSpeech: { transport: 'legacy', engine: 'unconfigured' },
  asrEngine: 'parakeet' as const,
  audioSource: 'mic' as const
}
const snap = (state: string, bytesDone = 0, profile = 'lean') => ({
  packageProfile: { profile },
  components: [{ componentId: PARAKEET, manifestIdentity: 'm'.repeat(64) }],
  backup: { state, bytesDone, bytesTotal: 670_000_000, nextAttemptAt: null }
})

function setup(snapshots: unknown[]) {
  let call = 0
  const speechPackState = vi.fn(async () => snapshots[Math.min(call++, snapshots.length - 1)])
  const speechPackAction = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('window', {
    toto: { speechPackState, speechPackAction, cloudSpeechCapability: vi.fn(async () => ({})) }
  })
  const onNotice = vi.fn()
  const render = () => {
    host.beginRender()
    return useCloudSpeechConsent({ current: onDeviceSettings }, onNotice)
  }
  return { onNotice, render, speechPackState, speechPackAction }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

/** As the app does it: the bar is on screen, and has read the backup once, before anyone presses Listen. */
const mount = async (render: () => unknown): Promise<void> => {
  render()
  await flush()
}

beforeEach(() => {
  host.reset()
  resetOnDeviceSpeechForTests()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Listen on a lean install while the on-device model is downloading', () => {
  it('holds the start, says the progress in plain words, nudges the download, and never shows a code', async () => {
    const { render, onNotice, speechPackAction } = setup([snap('downloading', 120_000_000)])
    await mount(render)
    const afterStart = vi.fn()
    const allowed = render().authorizeSettingsStart(onDeviceSettings, true, undefined, afterStart)
    expect(allowed).toBe(false)
    await flush()
    expect(onNotice).toHaveBeenCalledWith(
      'Downloading on-device speech, 120 MB of 670 MB. Listen starts as soon as it is ready.'
    )
    for (const [message] of onNotice.mock.calls) expect(String(message)).not.toMatch(/STALE|POLICY|\(/)
    expect(render().deferredStart).toBeNull()
    expect(speechPackAction).not.toHaveBeenCalled() // already downloading: nothing to nudge
  })

  it('starts by itself, once, as soon as the model is ready, and clears the notice', async () => {
    const { render, onNotice } = setup([
      snap('downloading', 120_000_000),
      snap('downloading', 120_000_000),
      snap('downloading', 400_000_000),
      snap('ready', 670_000_000)
    ])
    await mount(render)
    const afterStart = vi.fn()
    render().authorizeSettingsStart(onDeviceSettings, true, undefined, afterStart)
    await flush()
    await vi.advanceTimersByTimeAsync(1500)
    await vi.advanceTimersByTimeAsync(1500)
    await flush()
    expect(onNotice).toHaveBeenCalledWith(
      'Downloading on-device speech, 400 MB of 670 MB. Listen starts as soon as it is ready.'
    )
    expect(onNotice).toHaveBeenLastCalledWith(null)
    const flow = render()
    expect(flow.deferredStart).toEqual({ rescueExisting: true, afterStart })
    expect(flow.takeDeferredStart?.()).toEqual({ rescueExisting: true, afterStart })
  })

  it('asks the backup to start now when it is only waiting for its first scheduled attempt', async () => {
    const { render, speechPackAction } = setup([snap('waiting', 0), snap('waiting', 0), snap('downloading', 1_000_000)])
    await mount(render)
    render().authorizeSettingsStart(onDeviceSettings, true)
    await flush()
    expect(speechPackAction).toHaveBeenCalledExactlyOnceWith({
      componentId: PARAKEET,
      manifestIdentity: 'm'.repeat(64),
      action: 'backup-retry'
    })
  })

  it('stops with what to do, and starts nothing, when the download cannot finish', async () => {
    const { render, onNotice } = setup([snap('failed', 5_000_000)])
    await mount(render)
    expect(render().authorizeSettingsStart(onDeviceSettings, true)).toBe(false)
    await flush()
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(
      "On-device speech couldn't finish downloading. Check your internet connection, then open Settings, Speech and choose Try again."
    )
    expect(render().deferredStart).toBeNull()
  })

  it('walking away (cancel) ends the wait without starting', async () => {
    const { render } = setup([snap('downloading', 1), snap('downloading', 1), snap('ready', 670_000_000)])
    await mount(render)
    const flow = render()
    flow.authorizeSettingsStart(onDeviceSettings, true)
    await flush()
    flow.cancel()
    await vi.advanceTimersByTimeAsync(3000)
    await flush()
    expect(render().deferredStart).toBeNull()
  })

  it('a second Start while waiting does not start a second wait', async () => {
    const { render, speechPackState } = setup([snap('downloading', 1)])
    await mount(render)
    const flow = render()
    flow.authorizeSettingsStart(onDeviceSettings, true)
    await flush()
    const reads = speechPackState.mock.calls.length
    expect(flow.authorizeSettingsStart(onDeviceSettings, true)).toBe(false)
    await flush()
    expect(speechPackState.mock.calls.length).toBe(reads)
  })
})

describe('Listen starts at once when there is nothing to wait for', () => {
  it.each([
    ['the model is ready', snap('ready', 670_000_000)],
    ['the package bundles Parakeet', snap('not-applicable', 0, 'full')]
  ])('when %s', async (_name, snapshot) => {
    const { render, onNotice } = setup([snapshot])
    await primeOnDeviceSpeech()
    expect(render().authorizeSettingsStart(onDeviceSettings, true)).toBe(true)
    expect(onNotice).not.toHaveBeenCalled()
  })

  it("when nothing is known yet (first instant after launch), keeping today's behaviour", () => {
    const { render } = setup([snap('downloading', 1)])
    expect(render().authorizeSettingsStart(onDeviceSettings, true)).toBe(true)
  })

  it('for a cloud-selected profile, where the cloud check decides', async () => {
    const { render } = setup([snap('downloading', 1)])
    await primeOnDeviceSpeech()
    const cloud = { ...onDeviceSettings, brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' } }
    // The cloud route runs its own readiness check (asynchronously), so this start is handed to it.
    expect(render().authorizeSettingsStart(cloud, true)).toBe(false)
  })
})

describe('a start that is given up', () => {
  beforeEach(() => host.reset())
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['the person cancels', (flow: ReturnType<typeof useCloudSpeechConsent>) => flow.cancel()],
    [
      'readiness cannot be read',
      (flow: ReturnType<typeof useCloudSpeechConsent>) => flow.begin(true, 'deepgram-nova3', 'mic')
    ]
  ])('says so at once when %s', async (_name, giveUp) => {
    vi.stubGlobal('window', {
      toto: { cloudSpeechCapability: vi.fn(async () => Promise.reject(new Error('unreachable'))) }
    })
    const given = vi.fn()
    host.beginRender()

    giveUp(useCloudSpeechConsent({ current: onDeviceSettings }, vi.fn(), given))
    await flush()

    expect(given).toHaveBeenCalledTimes(1)
  })
})
