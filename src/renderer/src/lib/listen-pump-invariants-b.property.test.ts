import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createListenBrokerTransport } from './listen-broker-transport'
import { createListenDecodePump } from './listen-decode-pump'
import { PARAKEET_STALLED_MSG, feedParakeetWindow, windowHadSpeech } from './listen-parakeet-window'

const SEED = 20261129
const PROBE = 'a gente vai ver isso com você, não é, para o contrato agora'

type Outcome = 'ok' | 'empty' | 'echo' | 'throw' | 'silent-throw' | 'timeout' | 'epoch-bump'

function speech(id: number): Float32Array {
  const audio = new Float32Array(8)
  audio.fill(0.2)
  audio[0] = id
  return audio
}

function silence(): Float32Array {
  return new Float32Array(8)
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve()
}

function bag(): Record<string, any> {
  const box: Record<string, any> = {}
  return new Proxy(box, {
    get(target, prop) {
      if (typeof prop !== 'string') return target[prop as unknown as string]
      if (!(prop in target)) {
        const refLike =
          prop.endsWith('Ref') ||
          prop === 'queue' ||
          prop === 'busy' ||
          prop === 'channels' ||
          prop === 'parakeetFailures'
        if (refLike) target[prop] = { current: null }
      }
      return target[prop]
    },
    set(target, prop, value) {
      target[prop as string] = value
      return true
    }
  })
}

function liveHost(engine: 'parakeet' | 'whisper' | 'apple' | 'cloud' = 'parakeet') {
  const host = bag()
  const commits: string[] = []
  const begins: string[] = []
  const drops: string[] = []
  host.engineRef = { current: engine }
  host.queue = { current: [] as Array<Record<string, unknown>> }
  host.busy = { current: false }
  host.sessionEpochRef = { current: 1 }
  host.readyNow = () => true
  host.liveNow = () => true
  host.pausedNow = () => false
  host.parakeetFailures = { current: 0 }
  host.parakeetEmptyRunRef = { current: 0 }
  host.themDegradedRef = { current: null }
  host.lastThemEmbedRef = { current: null }
  host.cloudSttPushesRef = { current: new Map() }
  host.cloudCaptureIdRef = { current: 'cap' }
  host.asrLanguageRef = { current: 'English' }
  host.probePinnedRef = { current: false }
  host.probeWindowCountRef = { current: 0 }
  host.probeSwitchRunRef = { current: null }
  host.pinnedLangRef = { current: null }
  host.workerRef = { current: null }
  host.pendingWhisperEmbedRef = { current: null }
  host.pendingWhisperEpochRef = { current: 0 }
  host.pendingWhisperStartedAtRef = { current: undefined }
  host.state = { error: null as string | null }
  host.setState = (value: unknown) => {
    const apply = value as (prev: { error: string | null }) => unknown
    host.state = typeof value === 'function' ? apply(host.state) : value
  }
  host.beginProvisional = (speaker: string) => {
    begins.push(speaker)
  }
  host.clearProvisional = () => {}
  host.dropProvisionalSpeaker = (speaker: string) => {
    drops.push(speaker)
  }
  host.commitLine = (text: string) => {
    commits.push(text)
  }
  host.markMicSpeechAdmitted = () => {}
  host.setReadyNow = () => {}
  const pump = createListenDecodePump(() => host)
  return { host, commits, begins, drops, pump }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { window?: unknown }).window
})

describe('INV-21 one local decode owns busy, checked to bound 5', () => {
  const ops = ['enqueue', 'resolve', 'supersede'] as const

  function sequences(bound: number): string[][] {
    let layer: string[][] = [[]]
    const all: string[][] = []
    for (let length = 1; length <= bound; length += 1) {
      const next: string[][] = []
      for (const seq of layer) for (const op of ops) next.push([...seq, op])
      all.push(...next)
      layer = next
    }
    return all
  }

  it('INV-21 local pump steps keep at most one busy job, checked to bound 5', async () => {
    vi.useFakeTimers()
    const all = sequences(5)
    expect(all).toHaveLength((3 ** 6 - 3) / 2)
    for (const seq of all) {
      vi.clearAllTimers()
      const { host, commits, pump } = liveHost('parakeet')
      let pending: ((value: { text: string }) => void) | null = null
      ;(globalThis as { window?: unknown }).window = {
        toto: {
          parakeetFeed: () =>
            new Promise<{ text: string }>((resolve) => {
              pending = resolve
            })
        }
      }
      const model = {
        queue: [] as number[],
        inflight: null as number | null,
        busy: false,
        epoch: 1,
        jobEpoch: null as number | null,
        commits: [] as number[],
        nextId: 0
      }
      for (const op of seq) {
        if (op === 'enqueue') {
          model.nextId += 1
          const id = model.nextId
          pump.pushAudio('them', speech(id), false, id)
          if (!model.busy) {
            model.busy = true
            model.inflight = id
            model.jobEpoch = model.epoch
          } else model.queue.push(id)
        } else if (op === 'supersede') {
          model.epoch += 1
          host.sessionEpochRef.current = model.epoch
          if (model.inflight !== null) {
            const resolve = pending
            pending = null
            resolve?.({ text: String(model.inflight) })
            model.inflight = null
          }
          await flush()
        } else if (model.inflight !== null && model.jobEpoch === model.epoch) {
          const id = model.inflight
          const resolve = pending
          pending = null
          resolve?.({ text: String(id) })
          model.commits.push(id)
          model.inflight = null
          model.busy = false
          model.jobEpoch = null
          await flush()
          if (model.queue.length > 0) {
            const next = model.queue.shift() as number
            model.busy = true
            model.inflight = next
            model.jobEpoch = model.epoch
          }
        } else if (model.inflight !== null) {
          const resolve = pending
          pending = null
          resolve?.({ text: String(model.inflight) })
          model.inflight = null
          await flush()
        }
        const queued = host.queue.current.map((item) => (item.audio as Float32Array)[0])
        expect(host.busy.current, seq.join(' ')).toBe(model.busy)
        expect(queued, seq.join(' ')).toEqual(model.queue)
        expect(commits, seq.join(' ')).toEqual(model.commits.map(String))
        expect(pending !== null, seq.join(' ')).toBe(model.inflight !== null)
      }
    }
  })

  it('INV-21 the cloud pump drains without taking the local busy lock', async () => {
    const { host, pump } = liveHost('cloud')
    const pushed: string[] = []
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        cloudSttPush: async (_audio: Float32Array, speaker: string) => {
          pushed.push(speaker)
        }
      }
    }
    host.busy.current = false
    pump.pushAudio('you', speech(1), false, 1)
    pump.pushAudio('them', speech(2), true, 2)
    pump.pushAudio('them', speech(3), false, 3)
    pump.pushAudio('you', new Float32Array(0), false, 4)
    pump.pushAudio('you', speech(5), false, 5)
    await flush()
    expect(host.busy.current).toBe(false)
    expect(pushed).toEqual(['you', 'them', 'you'])
    expect(host.queue.current).toEqual([])
  })

  it('INV-21 a not-ready cloud pump leaves busy false and holds the frame', () => {
    const { host, pump } = liveHost('cloud')
    host.readyNow = () => false
    ;(globalThis as { window?: unknown }).window = { toto: { cloudSttPush: vi.fn() } }
    pump.pushAudio('them', speech(1), false, 1)
    expect(host.busy.current).toBe(false)
    expect(host.queue.current).toHaveLength(1)
    expect(windowToto().cloudSttPush).not.toHaveBeenCalled()
  })

  it('INV-16 a not-ready cloud hold does not fold a newer final across a partial', () => {
    const { host, pump } = liveHost('cloud')
    host.readyNow = () => false
    ;(globalThis as { window?: unknown }).window = { toto: { cloudSttPush: vi.fn() } }
    pump.pushAudio('you', speech(1), false, 1)
    pump.pushAudio('you', speech(2), true, 2)
    pump.pushAudio('you', speech(3), false, 3)
    const frames = host.queue.current as Array<{ audio: Float32Array; partial?: boolean }>
    expect(frames.map((item) => item.audio[0])).toEqual([1, 2, 3])
    expect(frames[0].audio.length).toBe(8)
    expect(frames[1].partial).toBe(true)
    expect(windowToto().cloudSttPush).not.toHaveBeenCalled()
  })

  it('INV-21 START_REQUEST clears busy before the admission await', async () => {
    const host = bag()
    host.sessionRef = { current: { startToken: null as symbol | null } }
    host.sessionEpochRef = { current: 4 }
    host.busy = { current: true }
    host.queue = { current: [{ audio: speech(1), speaker: 'them', partial: false }] }
    host.parakeetFailures = { current: 4 }
    host.parakeetEmptyRunRef = { current: 2 }
    host.engineRef = { current: 'parakeet' }
    host.workerRef = { current: null }
    host.workerIdleTimer = { current: null }
    host.captureStateRef = { current: { begin: () => ({ ok: true }) } }
    host.brokerRetainedStreamsRef = { current: {} }
    host.cloudSegmentLinesRef = { current: new Map() }
    host.cloudSttPushesRef = { current: new Map() }
    host.cloudSttFinalizingRef = { current: false }
    host.probePinnedRef = { current: true }
    host.probeWindowCountRef = { current: 8 }
    host.audioRecovery = { resetSystemRetry: vi.fn() }
    host.disarmNetworkRetry = vi.fn()
    host.clearNoSpeechWarning = vi.fn()
    host.clearStartToken = (token: symbol) => {
      if (host.sessionRef.current.startToken === token) host.sessionRef.current.startToken = null
    }
    host.setState = (value: unknown) => {
      const apply = value as (prev: { error: string | null }) => unknown
      host.view = typeof value === 'function' ? apply({ error: null }) : value
    }
    host.failAdmittedCapture = () => {}
    host.captureSessionIsOpen = () => true
    host.enterpriseLiveRef = { current: undefined }
    host.cloudSttProviderRef = { current: null }
    host.brokerSpeechRef = { current: null }
    host.asrLanguageRef = { current: 'English' }
    const actions: string[] = []
    host.commitSession = (action: { type: string; epoch?: number; startToken?: symbol }) => {
      actions.push(action.type)
      if (action.type === 'ARM_START' && action.startToken) host.sessionRef.current.startToken = action.startToken
      if (action.type === 'START_REQUEST') {
        host.sessionRef.current.epoch = action.epoch
        host.sessionRef.current.startToken = action.startToken ?? null
      }
    }
    let seen: { busy: boolean; epoch: number; queue: number } | null = null
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        setListeningState: () => {
          seen = {
            busy: host.busy.current,
            epoch: host.sessionEpochRef.current,
            queue: host.queue.current.length
          }
          return new Promise(() => {})
        }
      }
    }
    const broker = createListenBrokerTransport(() => host)
    let startError = ''
    const pending = broker.runListenStart('mic', 'fast', 'parakeet', 'English', 1_700_000_000_000)
    pending.catch((error: unknown) => {
      startError = error instanceof Error ? error.message : String(error)
    })
    await flush()
    expect(startError, JSON.stringify(host.view)).toBe('')
    expect(actions).toContain('START_REQUEST')
    expect(seen).toEqual({ busy: false, epoch: 5, queue: 0 })
    expect(host.parakeetFailures.current).toBe(0)
    expect(host.parakeetEmptyRunRef.current).toBe(0)
    expect(host.probePinnedRef.current).toBe(false)
    expect(host.probeWindowCountRef.current).toBe(0)
    expect(host.audioRecovery.resetSystemRetry).toHaveBeenCalledTimes(1)
    host.busy.current = true
    await broker.runListenStart('mic', 'fast', 'parakeet', 'English', 1_700_000_000_001)
    expect(host.busy.current).toBe(true)
    expect(actions.filter((type) => type === 'START_REQUEST')).toHaveLength(1)
    void pending
  })
})

function windowToto(): { cloudSttPush: ReturnType<typeof vi.fn> } {
  return (globalThis as { window: { toto: { cloudSttPush: ReturnType<typeof vi.fn> } } }).window.toto
}

describe('INV-23 decode outcomes stay inside the session, checked to bound 5', () => {
  const outcomeArb = fc.constantFrom<Outcome>('ok', 'empty', 'echo', 'throw', 'silent-throw', 'timeout', 'epoch-bump')

  function feedFor(outcome: Outcome, id: number): Promise<unknown> {
    if (outcome === 'throw' || outcome === 'silent-throw') return Promise.reject(new Error('feed down'))
    if (outcome === 'timeout') return new Promise(() => {})
    if (outcome === 'empty') return Promise.resolve('')
    if (outcome === 'echo') return Promise.resolve({ text: '', echo: true })
    return Promise.resolve({ text: String(id) })
  }

  it('INV-23 five-window outcome traces never cross an epoch, checked to bound 5', async () => {
    vi.useFakeTimers()
    await fc.assert(
      fc.asyncProperty(fc.array(outcomeArb, { minLength: 1, maxLength: 5 }), async (seq) => {
        const { host, commits, drops, pump } = liveHost('parakeet')
        let outcome: Outcome = 'ok'
        let id = 0
        let attempts = 0
        ;(globalThis as { window?: unknown }).window = {
          toto: {
            parakeetFeed: () => {
              attempts += 1
              return feedFor(outcome, id)
            }
          }
        }
        let failures = 0
        let stalled = false
        let stuck = false
        const expected: string[] = []
        for (let index = 0; index < seq.length; index += 1) {
          outcome = seq[index]
          id = index + 1
          const audible = outcome === 'silent-throw' ? silence() : speech(id)
          const started = host.sessionEpochRef.current
          pump.pushAudio('them', audible, false, id)
          if (stuck) {
            expect(commits, seq.join(',')).toEqual(expected)
            continue
          }
          if (outcome === 'epoch-bump') host.sessionEpochRef.current = started + 1
          if (outcome === 'timeout') {
            await vi.advanceTimersByTimeAsync(5_000)
            await flush()
            await vi.advanceTimersByTimeAsync(5_000)
          }
          await flush()
          if (outcome === 'epoch-bump') {
            stuck = true
            expect(host.busy.current, seq.join(',')).toBe(true)
            expect(commits, seq.join(',')).toEqual(expected)
            expect(host.parakeetFailures.current, seq.join(',')).toBe(failures)
            continue
          }
          if (outcome === 'ok') {
            expected.push(String(id))
            failures = 0
            stalled = false
          } else if (outcome === 'empty' || outcome === 'echo') {
            failures = 0
            stalled = false
          } else if (outcome === 'throw' || outcome === 'timeout') {
            failures += 1
            stalled = failures >= 3
          }
          expect(commits, seq.join(',')).toEqual(expected)
          expect(host.parakeetFailures.current, seq.join(',')).toBe(failures)
          expect(host.state.error === PARAKEET_STALLED_MSG, seq.join(',')).toBe(stalled)
          if (outcome === 'echo') expect(drops, seq.join(',')).toContain('them')
          expect(host.busy.current, seq.join(',')).toBe(false)
        }
        expect(attempts).toBeGreaterThan(0)
      }),
      { seed: SEED, numRuns: 100 }
    )
  })

  it('INV-23 three speech failures stall and the next success clears the note', async () => {
    const { host, commits, pump } = liveHost('parakeet')
    let fail = true
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: () => (fail ? Promise.reject(new Error('feed down')) : Promise.resolve('4'))
      }
    }
    for (let id = 1; id <= 3; id += 1) {
      pump.pushAudio('them', speech(id), false, id)
      await flush()
    }
    expect(host.parakeetFailures.current).toBe(3)
    expect(host.state.error).toBe(PARAKEET_STALLED_MSG)
    fail = false
    pump.pushAudio('them', speech(4), false, 4)
    await flush()
    expect(host.parakeetFailures.current).toBe(0)
    expect(host.state.error).toBeNull()
    expect(commits).toEqual(['4'])
  })

  it('INV-23 silence, echo, and an empty transcript do not count toward the stall', async () => {
    const { host, commits, drops, pump } = liveHost('parakeet')
    const modes = ['silent', 'silent', 'silent', 'echo', 'empty']
    let mode = 'silent'
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: () => {
          if (mode === 'silent') return Promise.reject(new Error('silent'))
          if (mode === 'echo') return Promise.resolve({ text: '', echo: true })
          return Promise.resolve('')
        }
      }
    }
    const buffers = [silence(), silence(), silence(), speech(4), speech(5)]
    for (let index = 0; index < modes.length; index += 1) {
      mode = modes[index]
      pump.pushAudio('them', buffers[index], false, index + 1)
      await flush()
    }
    expect(host.parakeetFailures.current).toBe(0)
    expect(host.state.error).toBeNull()
    expect(commits).toEqual([])
    // Each of the five finals ends its speaker's preview, whatever it gave, and the echo drops it once more itself.
    expect(drops).toEqual(['them', 'them', 'them', 'them', 'them', 'them'])
  })

  it('INV-23 a rejected first attempt still commits when the retry succeeds', async () => {
    const { host, commits, pump } = liveHost('parakeet')
    let calls = 0
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: () => {
          calls += 1
          if (calls === 1) return Promise.reject(new Error('once'))
          return Promise.resolve('kept')
        }
      }
    }
    pump.pushAudio('them', speech(1), false, 1)
    await flush()
    expect(calls).toBe(2)
    expect(host.parakeetFailures.current).toBe(0)
    expect(commits).toEqual(['kept'])
    expect(host.busy.current).toBe(false)
  })

  it('INV-23 a feed that never returns fails both attempts and decodes the next window', async () => {
    vi.useFakeTimers()
    const { host, commits, begins, pump } = liveHost('parakeet')
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: (audio: Float32Array) => {
          if (audio[0] === 1) return new Promise(() => {})
          return Promise.resolve({ text: String(audio[0]) })
        }
      }
    }
    pump.pushAudio('them', speech(1), false, 1)
    pump.pushAudio('them', speech(2), false, 2)
    pump.pushAudio('them', speech(3), false, 3)
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()
    expect(host.parakeetFailures.current).toBe(0)
    expect(commits).toEqual(['2', '3'])
    expect(begins.length).toBeGreaterThanOrEqual(3)
    expect(host.busy.current).toBe(false)
  })

  it('INV-23 a newer waiting window does not skip the in-flight placeholder', async () => {
    vi.useFakeTimers()
    const { host, begins, commits, pump } = liveHost('parakeet')
    const lines: Array<{ speaker: string; text: string; t: number; provisional?: boolean }> = []
    host.linesRef = { current: lines }
    host.provisionalRef = { current: null as { t: number; speaker: string } | null }
    host.setLines = (next: typeof lines) => {
      host.linesRef.current = next
    }
    host.beginProvisional = (speaker: string) => {
      begins.push(speaker)
      const t = begins.length
      host.provisionalRef.current = { t, speaker }
      host.linesRef.current = [...host.linesRef.current, { speaker, text: '…', t, provisional: true }]
    }
    host.clearProvisional = () => {
      const mark = host.provisionalRef.current
      host.provisionalRef.current = null
      if (!mark) return
      host.linesRef.current = host.linesRef.current.filter((line) => !(line.provisional && line.t === mark.t))
    }
    let releaseSecond: (value: { text: string }) => void = () => {}
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: (audio: Float32Array) => {
          if (audio[0] === 1) return new Promise(() => {})
          if (audio[0] === 2)
            return new Promise<{ text: string }>((resolve) => {
              releaseSecond = resolve
            })
          return Promise.resolve({ text: String(audio[0]) })
        }
      }
    }
    pump.pushAudio('them', speech(1), false, 1)
    pump.pushAudio('them', speech(2), false, 2)
    pump.pushAudio('them', speech(3), false, 3)
    await vi.advanceTimersByTimeAsync(10_000)
    await flush()
    const placeholders = () => host.linesRef.current.filter((line) => line.provisional && line.text === '…')
    expect(begins.length).toBeGreaterThanOrEqual(2)
    expect(placeholders()).toHaveLength(1)
    expect(host.busy.current).toBe(true)
    releaseSecond({ text: '2' })
    await flush()
    expect(commits).toEqual(['2', '3'])
    expect(placeholders().length).toBeLessThanOrEqual(1)
    expect(host.busy.current).toBe(false)
  })
})

describe('MQA-157 and MQA-012 through the decode pump', () => {
  it('MQA-157 a probe pins only for the same epoch, a live whisper auto session', async () => {
    const engines = ['whisper', 'parakeet'] as const
    const languages = ['auto', 'English'] as const
    for (const bump of [false, true]) {
      for (const live of [false, true]) {
        for (const engine of engines) {
          for (const language of languages) {
            const posted: Array<{ tentative?: boolean }> = []
            const { host, pump } = liveHost('whisper')
            host.engineRef.current = engine
            host.sessionEpochRef.current = 4
            host.liveNow = () => live
            host.asrLanguageRef.current = language
            host.workerRef.current = { postMessage: (message: { tentative?: boolean }) => posted.push(message) }
            let resolveFeed: (value: unknown) => void = () => {}
            ;(globalThis as { window?: unknown }).window = {
              toto: {
                parakeetFeed: () =>
                  new Promise((resolve) => {
                    resolveFeed = resolve
                  })
              }
            }
            pump.probeLanguageWindow(new Float32Array([0.2]), 'you', 10)
            if (bump) host.sessionEpochRef.current = 9
            resolveFeed({ text: PROBE })
            await flush()
            const shouldPin = !bump && live && engine === 'whisper' && language === 'auto'
            expect(
              posted.some((message) => message.tentative === true),
              `${bump}:${live}:${engine}:${language}`
            ).toBe(shouldPin)
          }
        }
      }
    }
  })

  it('MQA-012 an unpinned auto whisper session keeps probing after the opening burst', async () => {
    const { host, pump } = liveHost('whisper')
    host.asrLanguageRef.current = 'auto'
    host.workerRef.current = { postMessage: () => {} }
    const probed: number[] = []
    let current = 0
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: () => {
          probed.push(current)
          return Promise.resolve('')
        }
      }
    }
    for (let id = 1; id <= 8; id += 1) {
      current = id
      pump.pushAudio('them', speech(id), false, id)
      host.busy.current = false
    }
    expect(probed).toEqual([1, 2, 3, 4, 5, 6, 8])
    host.probePinnedRef.current = true
    host.busy.current = false
    pump.pushAudio('them', speech(9), false, 9)
    expect(probed).toEqual([1, 2, 3, 4, 5, 6, 8])
  })
})

describe('INV-24 admitted windows stay in capture order, checked to bound 40', () => {
  it('INV-24 shuffled delays under the live cap keep every non-empty window, checked to bound 40', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ empty: fc.boolean(), hold: fc.boolean() }), { minLength: 1, maxLength: 40 }),
        async (spec) => {
          const { host, commits, pump } = liveHost('parakeet')
          const resolvers: Array<() => void> = []
          ;(globalThis as { window?: unknown }).window = {
            toto: {
              parakeetFeed: (audio: Float32Array) =>
                new Promise<{ text: string }>((resolve) => {
                  const text = audio.length === 0 ? '' : String(audio[0])
                  resolvers.push(() => resolve({ text }))
                })
            }
          }
          const expected: string[] = []
          const releaseOne = async (): Promise<void> => {
            const resolve = resolvers.shift()
            if (!resolve) return
            resolve()
            await flush()
          }
          for (let index = 0; index < spec.length; index += 1) {
            while (host.busy.current && host.queue.current.length >= 32) await releaseOne()
            const id = index + 1
            const empty = spec[index].empty
            pump.pushAudio('them', empty ? new Float32Array(0) : speech(id), false, id)
            if (!empty) expected.push(String(id))
            if (!spec[index].hold) await releaseOne()
          }
          while (resolvers.length > 0) await releaseOne()
          expect(commits).toEqual(expected)
        }
      ),
      { seed: SEED, numRuns: 100 }
    )
  })

  it('INV-24 the newest window past the live cap is decoded and nothing is reordered', async () => {
    const { commits, pump } = liveHost('parakeet')
    const resolvers: Array<() => void> = []
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: (audio: Float32Array) =>
          new Promise<{ text: string }>((resolve) => {
            resolvers.push(() => resolve({ text: String(audio[0]) }))
          })
      }
    }
    for (let id = 1; id <= 40; id += 1) pump.pushAudio('them', speech(id), false, id)
    while (resolvers.length > 0) {
      resolvers.shift()?.()
      await flush()
    }
    expect(commits[0]).toBe('1')
    expect(commits).toContain('34')
    expect(commits).toContain('40')
    const ids = commits.map((text) => Number(text))
    expect(ids).toEqual([...ids].sort((left, right) => left - right))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('INV-24 an empty window does not erase the next admitted window', async () => {
    const { commits, pump } = liveHost('parakeet')
    const resolvers: Array<() => void> = []
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        parakeetFeed: (audio: Float32Array) =>
          new Promise<{ text: string }>((resolve) => {
            const text = audio.length === 0 ? '' : String(audio[0])
            resolvers.push(() => resolve({ text }))
          })
      }
    }
    pump.pushAudio('them', new Float32Array(0), false, 1)
    pump.pushAudio('them', speech(2), false, 2)
    while (resolvers.length > 0) {
      resolvers.shift()?.()
      await flush()
    }
    expect(commits).toEqual(['2'])
  })

  it('admits the last words the worklet hands over at Pause, and nothing once the session has ended', async () => {
    const paused = liveHost('parakeet')
    paused.host.pausedNow = () => true
    ;(globalThis as { window?: unknown }).window = { toto: { parakeetFeed: () => Promise.resolve('1') } }
    paused.pump.pushAudio('them', speech(1), false, 1)
    await flush()
    expect(paused.commits).toEqual(['1'])
    const ended = liveHost('parakeet')
    ended.host.liveNow = () => false
    ended.pump.pushAudio('you', speech(2), false, 2)
    expect(ended.host.queue.current).toEqual([])
    expect(ended.host.busy.current).toBe(false)
  })

  it('a session that is not ready queues the window and does not decode it', () => {
    const { host, pump } = liveHost('parakeet')
    host.readyNow = () => false
    ;(globalThis as { window?: unknown }).window = { toto: { parakeetFeed: vi.fn() } }
    pump.pushAudio('them', speech(1), false, 1)
    expect(host.queue.current).toHaveLength(1)
    expect(host.busy.current).toBe(false)
    expect(windowFeed()).not.toHaveBeenCalled()
  })
})

function windowFeed(): ReturnType<typeof vi.fn> {
  return (globalThis as { window: { toto: { parakeetFeed: ReturnType<typeof vi.fn> } } }).window.toto.parakeetFeed
}

describe('windowHadSpeech and the parakeet feed budget', () => {
  it('INV-23 a window below the speech floor is not speech, including an empty buffer', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -50, max: 50 }), { minLength: 0, maxLength: 32 }), (samples) => {
        const audio = Float32Array.from(samples, (sample) => sample / 1000)
        let sum = 0
        for (const value of audio) sum += value * value
        const rms = audio.length === 0 ? 0 : Math.sqrt(sum / audio.length)
        expect(windowHadSpeech(audio)).toBe(rms >= 0.001)
      }),
      { seed: SEED, numRuns: 200 }
    )
    expect(windowHadSpeech(new Float32Array(0))).toBe(false)
    expect(windowHadSpeech(Float32Array.from([0.001]))).toBe(true)
  })

  it('a hanging feed fails after one retry and does not report success', async () => {
    vi.useFakeTimers()
    let calls = 0
    const outcome = feedParakeetWindow(() => {
      calls += 1
      return new Promise<string>(() => {})
    }, 5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    const settled = await outcome
    expect(calls).toBe(2)
    expect(settled.ok).toBe(false)
  })
})
