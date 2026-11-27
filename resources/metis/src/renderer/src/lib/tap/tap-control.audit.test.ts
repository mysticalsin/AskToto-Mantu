/**
 * MQA-084 — startTapControl must not orphan a capturing keydown listener when capture fails.
 *
 * The listener is registered before the awaited capture, and stop() (only reachable via a resolved
 * session) is its only release path. A rejected acquisition has to remove it.
 * The Web Audio stack below is faked. vitest runs the node environment, with no jsdom harness.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { FEATURE_DIM } from './features'
import type { TapProfile } from './classify'
import { startTapControl } from './tap-control'

// --- fakes -------------------------------------------------------------------------------------

let keyListeners: Array<{ type: string; fn: unknown; capture: unknown }> = []
let getUserMedia = vi.fn()
let trackStops = 0
let inputSessionCounter = 0
let startInputSession: ReturnType<typeof vi.fn>
let stopInputSession: ReturnType<typeof vi.fn>
const inputContext = { authSessionGeneration: 7, contextRevision: 3 }

function inputLease(
  input: { source: string; purpose: string; activation: string },
  context: { authSessionGeneration: number; contextRevision: number },
  sessionId: string
) {
  return {
    sessionId,
    source: input.source,
    purpose: input.purpose,
    activation: input.activation,
    authSessionGeneration: context.authSessionGeneration,
    contextRevision: context.contextRevision,
    revision: 1,
    startedAt: 1_700_000_000_000,
    actionAuthority: false
  }
}

class FakeAudioContext {
  sampleRate = 48000
  destination = {}
  audioWorklet = { addModule: async (): Promise<void> => {} }
  createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
    return { connect: () => {}, disconnect: () => {} }
  }
  createGain(): { gain: { value: number }; connect: () => void; disconnect: () => void } {
    return { gain: { value: 1 }, connect: () => {}, disconnect: () => {} }
  }
  async close(): Promise<void> {}
}

class FakeAudioWorkletNode {
  port = {
    onmessage: null as unknown,
    postMessage: (_m: { sensitivity?: number }): void => {}
  }
  connect(): void {}
  disconnect(): void {}
}

const okStream = (): unknown => ({
  getTracks: () => [
    {
      stop: (): void => {
        trackStops++
      }
    }
  ]
})

function makeProfile(over: Partial<TapProfile> = {}): TapProfile {
  return {
    version: 1,
    sampleRate: 48000,
    micDeviceId: 'default',
    mean: new Array(FEATURE_DIM).fill(0),
    std: new Array(FEATURE_DIM).fill(1),
    zones: [{ name: 'Zone 1', centroid: new Array(FEATURE_DIM).fill(0) }],
    negatives: [],
    dAccept: 3,
    levelRange: { min: -4, max: -1 },
    createdAt: 1_700_000_000_000,
    ...over
  }
}

beforeEach(() => {
  keyListeners = []
  trackStops = 0
  inputSessionCounter = 0
  getUserMedia = vi.fn(async () => okStream())
  startInputSession = vi.fn(
    async (
      input: { source: string; purpose: string; activation: string },
      context: { authSessionGeneration: number; contextRevision: number }
    ) => ({
      ok: true as const,
      lease: inputLease(input, context, (++inputSessionCounter).toString(16).padStart(48, '0'))
    })
  )
  stopInputSession = vi.fn(async () => ({ ok: true as const }))
  vi.stubGlobal('window', {
    toto: {
      getInputSessionContext: vi.fn(async () => inputContext),
      startInputSession,
      confirmInputSession: vi.fn(async () => true),
      stopInputSession,
      onInputSessionRevoked: vi.fn(() => () => {})
    },
    addEventListener: (type: string, fn: unknown, capture: unknown) => {
      keyListeners.push({ type, fn, capture })
    },
    removeEventListener: (type: string, fn: unknown, capture: unknown) => {
      const i = keyListeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture)
      if (i >= 0) keyListeners.splice(i, 1)
    }
  })
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: (c: unknown) => getUserMedia(c),
      addEventListener: () => {},
      removeEventListener: () => {}
    }
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MQA-084 — startTapControl releases its keydown listener when the capture fails', () => {
  it('leaves no capturing keydown listener behind after a rejected acquisition', async () => {
    getUserMedia = vi.fn(async () => {
      throw new Error('NotAllowedError')
    })

    await expect(startTapControl({ profile: makeProfile(), sensitivity: 0.5, onEvent: () => {} })).rejects.toThrow(
      'NotAllowedError'
    )

    expect(keyListeners.filter((l) => l.type === 'keydown')).toHaveLength(0)
  })

  it('does not accumulate one orphaned listener per failed arm', async () => {
    getUserMedia = vi.fn(async () => {
      throw new Error('NotReadableError')
    })

    for (let i = 0; i < 5; i++) {
      await startTapControl({ profile: makeProfile(), sensitivity: 0.5, onEvent: () => {} }).catch(() => {})
    }

    expect(keyListeners.filter((l) => l.type === 'keydown')).toHaveLength(0)
  })

  it('still releases the listener through stop() on the success path', async () => {
    const s = await startTapControl({ profile: makeProfile(), sensitivity: 0.5, onEvent: () => {} })
    expect(keyListeners.filter((l) => l.type === 'keydown')).toHaveLength(1)

    s.stop()

    expect(keyListeners.filter((l) => l.type === 'keydown')).toHaveLength(0)
    expect(trackStops).toBe(1)
  })
})
