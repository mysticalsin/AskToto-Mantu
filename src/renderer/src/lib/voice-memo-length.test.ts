/**
 * A voice memo may run for ten minutes. The speech engines take at most 30 seconds in one call, so a long memo is
 * decoded in pieces while it is recorded and only the text is kept.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  createBarSpeakToWriteController,
  type BarSpeakAudioContext,
  type BarSpeakScriptProcessorNode,
  type BarSpeakToWriteDeps
} from './bar-speak-to-write'

const RATE = 16_000

function memo(extra: Record<string, unknown> = {}) {
  let processor: BarSpeakScriptProcessorNode | null = null
  const node = { connect: () => undefined, disconnect: () => undefined }
  const ctx: BarSpeakAudioContext = {
    sampleRate: RATE,
    destination: {},
    createMediaStreamSource: () => node,
    createScriptProcessor: () => (processor = { ...node, onaudioprocess: null }),
    close: async () => undefined
  }
  const sizes: number[] = []
  const texts: string[] = []
  let revoke = (): void => undefined
  const controller = createBarSpeakToWriteController({
    acquireMic: async () => ({
      stream: { getTracks: () => [] },
      admission: {
        revoked: false,
        release: async () => undefined,
        onRevoke: (cleanup: () => void) => {
          revoke = cleanup
          return () => undefined
        }
      }
    }),
    createAudioContext: () => ctx,
    parakeetFeed: async (samples: Float32Array) => {
      sizes.push(samples.length)
      return { text: `part${sizes.length}` }
    },
    onStateChange: () => undefined,
    onTranscript: (text: string) => void texts.push(text),
    maxDurationMs: 600_000,
    segmentMs: 25_000,
    setTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimer: () => undefined,
    ...extra
  } as unknown as BarSpeakToWriteDeps)
  const speak = (seconds: number): void => {
    for (let i = 0; i < seconds; i += 1)
      processor?.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(RATE).fill(0.1) } })
  }
  return { controller, speak, sizes, texts, revoke: () => revoke() }
}

describe('a long voice memo', () => {
  it('keeps everything said after the first 30 seconds', async () => {
    const m = memo()
    await m.controller.start()
    m.speak(90)
    const text = await m.controller.stop()
    expect(Math.max(...m.sizes)).toBeLessThanOrEqual(30 * RATE)
    expect(m.sizes.reduce((a, b) => a + b, 0)).toBe(90 * RATE)
    expect(text).toBe(m.sizes.map((_, i) => `part${i + 1}`).join(' '))
    expect(m.sizes.length).toBeGreaterThanOrEqual(3)
  })

  it('saves at the ten minute limit', async () => {
    const m = memo()
    await m.controller.start()
    m.speak(605)
    await vi.waitFor(() => expect(m.texts).toHaveLength(1))
    expect(m.sizes.reduce((a, b) => a + b, 0)).toBe(600 * RATE)
  })

  it('saves what was said when the microphone is taken away', async () => {
    const m = memo()
    await m.controller.start()
    m.speak(40)
    m.revoke()
    await vi.waitFor(() => expect(m.texts).toHaveLength(1))
    expect(m.sizes.reduce((a, b) => a + b, 0)).toBe(40 * RATE)
  })

  it('says so when a piece could not be transcribed, also on the second try', async () => {
    const onIncomplete = vi.fn()
    const m = memo({
      onIncomplete,
      parakeetFeed: async (samples: Float32Array) => {
        if (samples.length > 18 * RATE) throw new Error('engine stopped')
        return { text: 'rest' }
      }
    })
    await m.controller.start()
    m.speak(40)
    expect(await m.controller.stop()).toBe('rest')
    expect(onIncomplete).toHaveBeenCalledTimes(1)
  })

  it('tries a failed piece once more at stop and keeps it in its place', async () => {
    const onIncomplete = vi.fn()
    let calls = 0
    const m = memo({
      onIncomplete,
      parakeetFeed: async () => {
        calls += 1
        if (calls === 1) throw new Error('engine still loading')
        return { text: calls === 2 ? 'second' : 'first' }
      }
    })
    await m.controller.start()
    m.speak(40)
    expect(await m.controller.stop()).toBe('first second')
    expect(onIncomplete).not.toHaveBeenCalled()
  })

  it('gives a piece a minute per engine', async () => {
    const limits: number[] = []
    const m = memo({
      setTimer: (_fn: () => void, ms: number) => {
        limits.push(ms)
        return 0
      }
    })
    await m.controller.start()
    m.speak(30)
    await m.controller.stop()
    expect(limits).toContain(60_000)
    expect(limits).not.toContain(15_000)
  })
})

/** A device change while recording: the first microphone's state, then what a second request returns. */
function movingMic(reopen: () => Promise<unknown>) {
  let listening: (() => void) | undefined
  const first = { readyState: 'live', stop: vi.fn(), getSettings: () => ({ deviceId: 'headset' }) }
  let devices = [{ kind: 'audioinput', deviceId: 'headset', groupId: 'g1' }]
  const notices: string[] = []
  const getUserMedia = vi.fn(reopen)
  const m = memo({
    acquireMic: async (_c: unknown, _s: unknown, onDeviceChange?: () => void) => {
      listening = onDeviceChange
      return { stream: { getTracks: () => [first] } }
    },
    getUserMedia,
    listMics: async () => devices,
    onMicNotice: (notice: string) => void notices.push(notice)
  })
  return {
    ...m,
    notices,
    getUserMedia,
    unplug: () => {
      first.readyState = 'ended'
      devices = [{ kind: 'audioinput', deviceId: 'built-in', groupId: 'g2' }]
      listening?.()
    },
    otherDeviceChange: () => listening?.()
  }
}

describe('a voice memo when audio devices change', () => {
  const replacement = async () => ({ getTracks: () => [{ readyState: 'live', stop: () => undefined }] })

  it('carries on with the default microphone and says so once', async () => {
    const m = movingMic(replacement)
    await m.controller.start()
    m.speak(10)
    m.unplug()
    m.unplug()
    await vi.waitFor(() => expect(m.notices).toHaveLength(1))
    expect(m.notices[0]).toBe('Microphone changed, now using the default')
    expect(m.getUserMedia).toHaveBeenCalledTimes(1)
    m.speak(10)
    await m.controller.stop()
    expect(m.sizes.reduce((a, b) => a + b, 0)).toBe(20 * RATE)
  })

  it('saves what was said when no microphone can be opened', async () => {
    const m = movingMic(async () => {
      throw new Error('NotFoundError')
    })
    await m.controller.start()
    m.speak(10)
    m.unplug()
    await vi.waitFor(() => expect(m.texts).toHaveLength(1))
    expect(m.notices).toEqual(['Microphone changed, memo saved up to here'])
    expect(m.sizes).toEqual([10 * RATE])
  })

  it('does nothing when the microphone in use is still there', async () => {
    const m = movingMic(replacement)
    await m.controller.start()
    m.otherDeviceChange()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(m.getUserMedia).not.toHaveBeenCalled()
    expect(m.notices).toEqual([])
  })

  it('says so when the chosen microphone is not connected', async () => {
    const notices: string[] = []
    const m = memo({
      getMicDeviceId: () => 'unplugged',
      acquireMic: async () => ({
        stream: { getTracks: () => [{ stop: () => undefined, getSettings: () => ({ deviceId: 'built-in' }) }] }
      }),
      onMicNotice: (notice: string) => void notices.push(notice)
    })
    await m.controller.start()
    expect(notices).toEqual(['Chosen microphone not found, using the default'])
  })
})
