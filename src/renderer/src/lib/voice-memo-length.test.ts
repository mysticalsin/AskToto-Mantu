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

  it('says so when a piece could not be transcribed', async () => {
    const onIncomplete = vi.fn()
    let calls = 0
    const m = memo({
      onIncomplete,
      parakeetFeed: async () => {
        if (++calls === 1) throw new Error('engine stopped')
        return { text: 'rest' }
      }
    })
    await m.controller.start()
    m.speak(40)
    expect(await m.controller.stop()).toBe('rest')
    expect(onIncomplete).toHaveBeenCalledTimes(1)
  })
})
