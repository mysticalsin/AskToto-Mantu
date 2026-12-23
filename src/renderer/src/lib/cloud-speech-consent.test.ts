/**
 * LS-2 (S8): the start flow checks cloud readiness before Listen runs. When cloud speech is unavailable (offline, not
 * enrolled, route not ready) and the on-device backup is ready, it hands Listen a marked on-device start instead of a
 * dead-end notice; it never does so for a consent or policy refusal, under CLOUD_ONLY, or while the backup is not ready.
 *
 * The hook runs against a tiny React shim (state, refs, callbacks) so the real `useCloudSpeechConsent` is exercised.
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

const { useCloudSpeechConsent } = await import('./cloud-speech-consent')

const settings = {
  brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' },
  audioSource: 'mic' as const,
  enterpriseLive: undefined as unknown
}
const route = { engine: 'deepgram-nova3', routeId: 'deepgram-via-gateway', modelId: 'nova-3' }
const readyCapability = {
  disclosureVersion: 'cloud-speech-v1',
  selected: route,
  allowed: [route],
  ready: true,
  refusal: null
}
const refused = (refusal: string) => ({
  disclosureVersion: 'cloud-speech-v1',
  selected: null,
  allowed: [],
  ready: false,
  refusal
})
const backup = (state: string, bytesDone = 100) => ({ backup: { state, bytesDone, bytesTotal: 100 } })

function setup(options: { capability: unknown; snapshot?: unknown; online?: boolean; enterpriseLive?: unknown }) {
  vi.stubGlobal('navigator', { onLine: options.online ?? true })
  vi.stubGlobal('window', {
    toto: {
      cloudSpeechCapability: vi.fn(async () => options.capability),
      ...(options.snapshot === undefined
        ? {}
        : {
            speechPackState: vi.fn(async () => options.snapshot),
            getSettings: vi.fn(async () => ({ localSpeechPack: 'offered' }))
          })
    }
  })
  const onNotice = vi.fn()
  const settingsRef = { current: { ...settings, enterpriseLive: options.enterpriseLive } }
  const render = () => {
    host.beginRender()
    return useCloudSpeechConsent(settingsRef, onNotice)
  }
  return { onNotice, render }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

async function begin(options: Parameters<typeof setup>[0], afterStart?: () => void) {
  const { onNotice, render } = setup(options)
  const allowed = (render().authorizeSettingsStart as (...args: unknown[]) => boolean)(
    settings,
    true,
    undefined,
    afterStart
  )
  await flush()
  return { allowed, onNotice, flow: render() }
}

beforeEach(() => host.reset())
afterEach(() => vi.unstubAllGlobals())

describe('start flow: cloud speech unavailable before the meeting', () => {
  it('starts on-device, with a marked start and no cloud consent dialog, when offline and the backup is ready', async () => {
    const { allowed, onNotice, flow } = await begin({
      capability: readyCapability,
      snapshot: backup('ready'),
      online: false
    })
    expect(allowed).toBe(false) // this start is replaced by the deferred on-device one
    expect(flow.request).toBeNull()
    expect(onNotice).not.toHaveBeenCalled()
    expect(flow.deferredStart).toEqual({
      rescueExisting: true,
      consent: {
        engine: 'deepgram-nova3',
        requestedTracks: ['microphone'],
        disclosureVersion: 'cloud-speech-v1',
        onDeviceFallback: { code: 'TRANSPORT' }
      }
    })
    expect(flow.takeDeferredStart?.()).toEqual(flow.deferredStart)
    expect(render2(flow).deferredStart).toBeNull()
  })

  it('starts on-device when the route is not ready and the backup is ready', async () => {
    const { flow, onNotice } = await begin({ capability: refused('NOT_READY'), snapshot: backup('ready') })
    expect(onNotice).not.toHaveBeenCalled()
    expect(flow.deferredStart?.consent?.onDeviceFallback).toEqual({ code: 'NOT_READY' })
  })

  it('starts on-device when the device is not enrolled', async () => {
    const { flow } = await begin({ capability: refused('NOT_CONFIGURED'), snapshot: backup('ready') })
    expect(flow.deferredStart?.consent?.onDeviceFallback).toEqual({ code: 'NOT_CONFIGURED' })
  })

  it('says how far the backup is, and starts nothing, while it is still downloading', async () => {
    const { flow, onNotice } = await begin({ capability: refused('NOT_READY'), snapshot: backup('downloading', 42) })
    expect(flow.deferredStart).toBeNull()
    expect(flow.request).toBeNull()
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(
      "Couldn't reach cloud speech. The on-device backup is still downloading (42%); try again in a few minutes."
    )
  })

  it('keeps today’s notice on a package that bundles Parakeet', async () => {
    const { flow, onNotice } = await begin({ capability: refused('NOT_READY') })
    expect(flow.deferredStart).toBeNull()
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(
      "Cloud speech couldn't start. Try again, or choose on-device speech in Settings → Speech & dictation."
    )
  })

  it.each(['CONSENT', 'POLICY'])('never starts on-device for a %s refusal', async (refusal) => {
    const { flow, onNotice } = await begin({ capability: refused(refusal), snapshot: backup('ready') })
    expect(flow.deferredStart).toBeNull()
    expect(onNotice).toHaveBeenCalledExactlyOnceWith(
      "Cloud speech couldn't start. Try again, or choose on-device speech in Settings → Speech & dictation."
    )
    expect(onNotice.mock.calls[0][0]).not.toContain(refusal)
  })

  it('never starts on-device under a managed cloud-only profile', async () => {
    const { flow, onNotice } = await begin({
      capability: refused('NOT_READY'),
      snapshot: backup('ready'),
      enterpriseLive: { managed: true, inferenceMode: 'cloud-only', summaryOnly: false }
    })
    expect(flow.deferredStart).toBeNull()
    expect(onNotice).toHaveBeenCalledOnce()
  })

  it('still asks for cloud consent when cloud speech is healthy and the device is online', async () => {
    const { flow, onNotice } = await begin({ capability: readyCapability, snapshot: backup('ready') })
    expect(flow.deferredStart).toBeNull()
    expect(onNotice).not.toHaveBeenCalled()
    expect(flow.request).toMatchObject({ engine: 'deepgram-nova3', tracks: ['microphone'], route })
  })

  it('shows the consent dialog as before when offline but no ready backup exists', async () => {
    const { flow } = await begin({ capability: readyCapability, snapshot: backup('failed'), online: false })
    expect(flow.deferredStart).toBeNull()
    expect(flow.request).not.toBeNull()
  })
})

describe('start flow: authorizing a marked on-device start', () => {
  it('lets a marked start through without cloud consent, and refuses a mismatched cloud consent as before', () => {
    const { render } = setup({ capability: readyCapability })
    const flow = render()
    const marked = {
      engine: 'deepgram-nova3',
      requestedTracks: ['microphone'],
      disclosureVersion: 'cloud-speech-v1',
      onDeviceFallback: { code: 'TRANSPORT' }
    } as never
    expect(flow.authorizeSettingsStart(settings, true, marked)).toBe(true)
    const plain = { ...(marked as object), onDeviceFallback: undefined } as never
    expect(flow.authorizeSettingsStart(settings, true, plain)).toBe(true)
    const wrongTracks = { ...(plain as object), requestedTracks: ['system'] } as never
    expect(flow.authorizeSettingsStart(settings, true, wrongTracks)).toBe(false)
  })
})

// Re-render the hook to read the state after `takeDeferredStart`.
function render2(_flow: unknown): { deferredStart: unknown } {
  host.beginRender()
  return useCloudSpeechConsent({ current: settings }, () => {})
}

describe("start flow: the caller's continuation follows the start", () => {
  it('the consent request carries it to the accepted start', async () => {
    const afterStart = vi.fn()
    const { flow } = await begin({ capability: readyCapability, snapshot: backup('ready') }, afterStart)
    expect(flow.request).not.toBeNull()
    const accepted = flow.accept() as { afterStart?: () => void } | null
    expect(accepted?.afterStart).toBe(afterStart)
  })

  it('a deferred on-device start carries it too', async () => {
    const afterStart = vi.fn()
    const { flow } = await begin({ capability: readyCapability, snapshot: backup('ready'), online: false }, afterStart)
    expect((flow.deferredStart as { afterStart?: unknown } | null)?.afterStart).toBe(afterStart)
  })
})
