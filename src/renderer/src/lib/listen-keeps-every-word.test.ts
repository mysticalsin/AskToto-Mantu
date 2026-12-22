import { describe, expect, it, vi } from 'vitest'
import {
  BEHIND_MSG,
  missingSpeechSamples,
  noteBacklog,
  noteLostWindow,
  offerParkedWindow,
  syncAdmittedEpoch,
  takeWindow
} from './listen-admitted-queue'
import { flushCaptureChannel } from './listen-audio-recovery'
import { gateStartEngine, loadParakeet, MODEL_FALLBACK_NOTE, noteAfterCapture } from './listen-engine-fallback'
import { feedParakeetWindow, parakeetWarming } from './listen-parakeet-window'
import { offerWindow, trimQueue } from './listen-queue-policy'
import {
  missingSpeechMessage,
  stopBannerError,
  stopDrainNoProgressMs,
  STOP_DRAIN_INCOMPLETE_MSG
} from './listen-stop-drain'

const seconds = (n: number): Float32Array => new Float32Array(n * 16_000).fill(0.25)
type Window = { id: string; speaker: string; partial?: boolean; audio: Float32Array }
const win = (id: string, speaker: string, partial = false, length = 1): Window => ({
  id,
  speaker,
  partial,
  audio: seconds(length)
})

describe('Stop waits for a decoder that is still working', () => {
  it('gives each engine longer than its worst single window', () => {
    expect(stopDrainNoProgressMs('parakeet')).toBeGreaterThan(2 * 5_000)
    expect(stopDrainNoProgressMs('cohere')).toBeGreaterThan(15_000)
    expect(stopDrainNoProgressMs('apple')).toBeGreaterThan(5_000)
    expect(stopDrainNoProgressMs('whisper')).toBe(180_000)
  })

  it('says how much speech is missing: waiting, in flight and lost', () => {
    const queue = {}
    syncAdmittedEpoch(queue, 1)
    const live = [win('a', 'them', false, 6), win('b', 'them', false, 6), win('p', 'you', true, 4)]
    expect(takeWindow(queue, live)?.id).toBe('a')
    noteLostWindow(queue)
    takeWindow(queue, live)
    expect(missingSpeechSamples(queue, live, true)).toBe(12 * 16_000)
    expect(missingSpeechMessage(12 * 16_000)).toBe('About 12 seconds of speech could not be transcribed.')
    expect(missingSpeechMessage(0)).toBeNull()
    const banner = stopBannerError(
      null,
      { flushIncomplete: false, drainIncomplete: true, missingSamples: 6 * 16_000 },
      false
    )
    expect(banner).toBe(`${STOP_DRAIN_INCOMPLETE_MSG} About 6 seconds of speech could not be transcribed.`)
  })
})

describe('backlog', () => {
  it('drops a preview before any finished window', () => {
    const queue = [win('f1', 'them'), win('p', 'them', true), win('f2', 'them'), win('f3', 'them')]
    expect(trimQueue(queue, 3).map((job) => job.id)).toEqual(['f1', 'f2', 'f3'])
  })

  it('forgets a stale preview instead of parking finished speech behind it', () => {
    const live = [win('p', 'them', true), win('f1', 'them')]
    const overflow: Window[] = []
    offerParkedWindow(live, overflow, win('f2', 'them'), false, 2, offerWindow)
    expect(live.map((job) => job.id)).toEqual(['f1', 'f2'])
    expect(overflow).toEqual([])
  })

  it('shows one note when far behind and clears only its own note once caught up', () => {
    const queue = { current: [] as Window[] }
    const slot = syncAdmittedEpoch(queue, 1)
    let state: { error: string | null } = { error: null }
    const setState = (next: (s: typeof state) => typeof state): void => void (state = next(state))
    slot.overflow.push(...Array.from({ length: 6 }, (_, i) => win(`w${i}`, 'them', false, 6)))
    noteBacklog(queue, true, setState)
    expect(state.error).toBe(BEHIND_MSG)
    slot.overflow.length = 0
    noteBacklog(queue, true, setState)
    expect(state.error).toBeNull()
    // The start-up model note must not hide that the transcript is now behind.
    state = { error: MODEL_FALLBACK_NOTE }
    slot.overflow.push(...Array.from({ length: 6 }, (_, i) => win(`v${i}`, 'them', false, 6)))
    noteBacklog(queue, true, setState)
    expect(state.error).toBe(BEHIND_MSG)
    slot.overflow.length = 0
    state = { error: 'Microphone lost' }
    noteBacklog(queue, true, setState)
    expect(state.error).toBe('Microphone lost')
  })
})

describe('the first sentence survives a cold speech model', () => {
  it('loads the model at Listen start and starts the window budget only once it is loaded', async () => {
    vi.useFakeTimers()
    try {
      let loaded!: () => void
      const ensure = vi.fn(() => new Promise<{ ok: boolean }>((done) => (loaded = () => done({ ok: true }))))
      const bridge = {
        parakeetStatus: async () => ({ ready: true }),
        parakeetEnsure: ensure,
        onParakeetProgress: () => () => {}
      }
      await expect(
        loadParakeet(
          bridge,
          () => true,
          () => {}
        )
      ).resolves.toBe('ready')
      const feed = vi.fn(async () => 'first sentence')
      const result = feedParakeetWindow(feed, 5_000)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(ensure).toHaveBeenCalledOnce()
      expect(feed).not.toHaveBeenCalled()
      expect(parakeetWarming()).toBe(true)
      loaded()
      await expect(result).resolves.toEqual({ ok: true, value: 'first sentence' })
      expect(parakeetWarming()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a device change keeps the buffered audio', () => {
  it('asks the worklet for its buffered audio and waits for it before the channel closes', async () => {
    let listener: ((event: { data: unknown }) => void) | undefined
    const posted: { type: string; requestId: string }[] = []
    const port = {
      postMessage: (message: { type: string; requestId: string }) => posted.push(message),
      addEventListener: (_: string, next: typeof listener) => (listener = next),
      removeEventListener: () => {}
    }
    let done = false
    const flushed = flushCaptureChannel({ worklet: { port } } as never)?.then(() => (done = true))
    await Promise.resolve()
    expect(posted[0]?.type).toBe('seal-and-flush')
    expect(done).toBe(false)
    listener?.({ data: { type: 'flush-ack', requestId: posted[0]!.requestId } })
    await flushed
    expect(done).toBe(true)
  })
})

describe('Listen starts with a ready model', () => {
  const deps = (modelReady: boolean, covers = true) => ({
    whisperRuntimeAvailable: () => true,
    parakeetReady: async () => true,
    modelReady: async () => modelReady,
    parakeetCovers: async () => covers
  })

  it('uses the ready on-device model while the preferred one is not ready, and says so', async () => {
    for (const engine of ['whisper', 'cohere'] as const) {
      expect(await gateStartEngine(engine, undefined, undefined, deps(false))).toEqual({
        ok: true,
        engine: 'parakeet',
        note: MODEL_FALLBACK_NOTE
      })
      expect(await gateStartEngine(engine, undefined, undefined, deps(true))).toMatchObject({ engine, note: null })
    }
    expect(noteAfterCapture('parakeet', MODEL_FALLBACK_NOTE, null)).toBe(MODEL_FALLBACK_NOTE)
  })

  it('keeps the preferred engine for a language the on-device model lacks', async () => {
    expect(await gateStartEngine('whisper', undefined, undefined, deps(false, false))).toMatchObject({
      engine: 'whisper'
    })
  })
})
