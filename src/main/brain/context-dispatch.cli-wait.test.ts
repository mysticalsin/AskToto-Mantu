import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { contextRecord, quoteAsData } from '@shared/context-authority'
import type { ContextManifestEntry } from '@shared/context-manifest'
import { contextWaitCapMs, createBrainContextDispatch, raceContextWait } from './context-dispatch'
import { areBrainContextRecordsCurrent } from './context'
import { askBrainLookup } from './ask-brain-policy'
import { createBrainContextEnvelope, unavailableBrainContextEnvelope, type BrainContextOwner } from './context-envelope'
import type { MemoryServerRecord, MemoryServerResult } from '../memory-server/contract'

vi.mock('electron')
vi.mock('./context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./context')>()),
  areBrainContextRecordsCurrent: vi.fn(async () => true),
  areBrainContextSourcesCurrent: vi.fn(async () => true)
}))

const owner: BrainContextOwner = {
  authSessionGeneration: 2,
  contextRevision: 3,
  brainRevision: 4,
  profileKey: 'a'.repeat(64)
}

const CAP = 1500
const SUGGEST_CAP = 200
const block = quoteAsData(contextRecord('connector', 'synthetic wiki hit'), 'Fake Wiki/search')
type Gathered = { blocks: readonly string[]; sources: readonly ContextManifestEntry[] }
const gathered: Gathered = {
  blocks: [block],
  sources: [{ origin: 'connector', authority: 'data', sourceId: 'mcp-fake-search', bytes: block.length, via: 'ask' }]
}

const readyEnvelope = () =>
  createBrainContextEnvelope(owner, {
    block: 'Maria promised pricing.',
    matched: true,
    sourceReferences: [],
    sourceReferencesComplete: true,
    recordFingerprints: [{ kind: 'person', slug: 'maria-silva', digest: 'b'.repeat(64) }]
  })

function setup(
  gather: (prompt: string, signal?: AbortSignal, onFound?: (found: Gathered) => void) => Promise<Gathered>,
  extra: { ready?: boolean; recall?: () => Promise<MemoryServerResult<MemoryServerRecord[]>>; mode?: string } = {}
) {
  const req: {
    id: string
    mode?: string
    prompt: string
    transcript: string
    brainContext?: string
    researchContext?: string
  } = {
    id: 'turn-cli-wait-1',
    prompt: 'Find the synthetic roadmap',
    transcript: '',
    ...(extra.mode ? { mode: extra.mode } : {})
  }
  const applied: Array<ContextManifestEntry[]> = []
  const onError = vi.fn()
  const dispatch = vi.fn()
  const brain = createBrainContextDispatch({
    getSettings: () => ({}) as Settings,
    currentOwner: () => owner,
    req,
    streams: new Map<string, { abort: () => void }>(),
    onError,
    onApplied: (_text, sources) => applied.push([...(sources ?? [])]),
    ...(extra.recall ? { memoryServer: { recall: extra.recall } } : {}),
    research: { question: () => 'Find the synthetic roadmap', gather }
  })
  brain.set(extra.ready ? readyEnvelope() : unavailableBrainContextEnvelope(owner))
  return { req, applied, onError, dispatch, brain }
}

describe('contextWaitCapMs', () => {
  it('caps a typed or bar answer routed to a CLI provider at 1.5 seconds', () => {
    expect(contextWaitCapMs('cli', 'answer')).toBe(CAP)
  })

  // The read is slowest on the first ask after a launch or a changed meeting. An API answer is not slow by nature,
  // so it waits longer for its meeting notes than a CLI answer, but never without end.
  it('gives a typed answer on an API provider 10 seconds, and leaves vision uncapped', () => {
    expect(contextWaitCapMs('openai', 'answer')).toBe(10_000)
    expect(contextWaitCapMs('anthropic', 'answer')).toBe(10_000)
    expect(contextWaitCapMs('cli', 'vision')).toBeUndefined()
  })

  // Deliberately replaces the old pin "a live suggest is never capped here": ASK-FR-26 caps it at 200 ms on every provider.
  it('ASK-AC-26: caps a live suggestion at 200 ms on every provider kind, CLI included', () => {
    expect(contextWaitCapMs('openai', 'suggest')).toBe(SUGGEST_CAP)
    expect(contextWaitCapMs('cli', 'suggest')).toBe(SUGGEST_CAP)
    expect(contextWaitCapMs('', 'suggest')).toBe(200)
  })
})

describe('brain context dispatch with a wait cap', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  it('ASK-AC-26: a slow brain lookup never delays a live suggestion past 200 ms, and it sends without brain context', async () => {
    const t = setup(() => new Promise<Gathered>(() => {}), { ready: true })
    t.brain.dispatch(undefined, t.dispatch, contextWaitCapMs('openai', 'suggest'))

    await vi.advanceTimersByTimeAsync(SUGGEST_CAP - 1)
    expect(t.dispatch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.researchContext).toBeUndefined()
    expect(t.onError).not.toHaveBeenCalled()
  })

  describe('send-time re-proof of a held slice (ASK-AC-26)', () => {
    // These need Date too: the dispatch wait deducts the time the brain read already spent under hold().
    beforeEach(() => {
      vi.useRealTimers()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    })

    const reproof = (ms: number) =>
      vi
        .mocked(areBrainContextRecordsCurrent)
        .mockImplementationOnce(() => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), ms)))

    it('keeps a found slice when the lookup used the whole 200 ms and the re-proof lands within 50 ms', async () => {
      const t = setup(async () => ({ blocks: [], sources: [] }), { ready: true, mode: 'suggest' })
      const hold = t.brain.hold()
      await vi.advanceTimersByTimeAsync(SUGGEST_CAP + 20)
      hold.release()
      reproof(30)
      t.brain.dispatch(undefined, t.dispatch, contextWaitCapMs('openai', 'suggest'))

      await vi.advanceTimersByTimeAsync(30)
      expect(t.dispatch).toHaveBeenCalledTimes(1)
      expect(t.req.brainContext).toContain('Maria promised pricing.')
    })

    it('drops the slice, for good, when the re-proof is slower than the 50 ms floor', async () => {
      const t = setup(async () => ({ blocks: [], sources: [] }), { ready: true, mode: 'suggest' })
      const hold = t.brain.hold()
      await vi.advanceTimersByTimeAsync(SUGGEST_CAP + 20)
      hold.release()
      reproof(80)
      t.brain.dispatch(undefined, t.dispatch, contextWaitCapMs('openai', 'suggest'))

      await vi.advanceTimersByTimeAsync(50)
      expect(t.dispatch).toHaveBeenCalledTimes(1)
      expect(t.req.brainContext).toBeUndefined()

      await vi.advanceTimersByTimeAsync(200)
      expect(t.dispatch).toHaveBeenCalledTimes(1)
      expect(t.req.brainContext).toBeUndefined()
    })

    it('bounds a provider-retry re-proof of a live suggestion by the same floor', async () => {
      const t = setup(async () => ({ blocks: [], sources: [] }), { ready: true, mode: 'suggest' })
      reproof(500)
      let settled = false
      void Promise.resolve(t.brain.refresh()).then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(50)
      expect(settled).toBe(true)
      expect(t.req.brainContext).toBeUndefined()
    })
  })

  it('ASK-AC-26: a second live suggestion skips the lookup while the first is still running, then lookups resume', async () => {
    const log = vi.fn()
    let finishFirst: (v: string) => void = () => {}
    const first = askBrainLookup(
      { mode: 'suggest', wait: SUGGEST_CAP, race: raceContextWait, log },
      () => new Promise<string>((resolve) => (finishFirst = resolve))
    )
    await vi.advanceTimersByTimeAsync(SUGGEST_CAP)
    await expect(first).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledTimes(1)

    const build = vi.fn(async () => 'second')
    await expect(
      askBrainLookup({ mode: 'suggest', wait: SUGGEST_CAP, race: raceContextWait, log }, build)
    ).resolves.toBeUndefined()
    expect(build).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledTimes(1) // a skip logs nothing

    finishFirst('late')
    await vi.advanceTimersByTimeAsync(0)
    await expect(
      askBrainLookup({ mode: 'suggest', wait: SUGGEST_CAP, race: raceContextWait, log }, build)
    ).resolves.toBe('second')
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('ASK-AC-26: a lookup that lands after the cap cannot mark the ask as brain-matched', async () => {
    let live: () => boolean = () => true
    let finish: (v: string) => void = () => {}
    const p = askBrainLookup({ mode: 'answer', wait: SUGGEST_CAP, race: raceContextWait, log: vi.fn() }, (l) => {
      live = l
      return new Promise<string>((resolve) => (finish = resolve))
    })
    expect(live()).toBe(true)
    await vi.advanceTimersByTimeAsync(SUGGEST_CAP)
    await expect(p).resolves.toBeUndefined()
    expect(live()).toBe(false)
    finish('late')
  })

  it('ASK-AC-26: the raced lookup for a suggestion resolves undefined at the cap while the slow work is still pending', async () => {
    let finished = false
    const slow = new Promise<string>((resolve) =>
      setTimeout(() => {
        finished = true
        resolve('late')
      }, 5_000)
    )
    const raced = raceContextWait(slow, contextWaitCapMs('', 'suggest'))
    await vi.advanceTimersByTimeAsync(SUGGEST_CAP)
    await expect(raced).resolves.toBeUndefined()
    expect(finished).toBe(false)
  })

  it('dispatches without the context once the cap passes while research is still running', async () => {
    const t = setup(() => new Promise<Gathered>(() => {}))
    t.brain.dispatch(undefined, t.dispatch, CAP)

    await vi.advanceTimersByTimeAsync(CAP - 1)
    expect(t.dispatch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.researchContext).toBeUndefined()
    expect(t.req.brainContext).toBeUndefined()
    expect(t.onError).not.toHaveBeenCalled()
  })

  it('does not attach, or report as applied, a result that lands after the dispatch went out', async () => {
    let finish: (g: Gathered) => void = () => {}
    const t = setup(() => new Promise<Gathered>((resolve) => (finish = resolve)))
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)
    expect(t.dispatch).toHaveBeenCalledTimes(1)

    finish(gathered)
    await vi.advanceTimersByTimeAsync(0)

    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.researchContext).toBeUndefined()
    expect(t.applied.flat().map((e) => e.sourceId)).not.toContain('mcp-fake-search')
  })

  it('dispatches as soon as the lookups finish when they beat the cap, with the context attached', async () => {
    const t = setup(async () => gathered)
    t.brain.dispatch(undefined, t.dispatch, CAP)

    await vi.advanceTimersByTimeAsync(0)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.researchContext).toContain('synthetic wiki hit')

    await vi.advanceTimersByTimeAsync(CAP * 2)
    expect(t.dispatch).toHaveBeenCalledTimes(1) // the cap timer never fires a second dispatch
  })

  it('keeps the local brain context when its file proof settled and only the remote lookups are late', async () => {
    const t = setup(() => new Promise<Gathered>(() => {}), { ready: true, recall: () => new Promise<never>(() => {}) })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)

    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.brainContext).toBe('Maria promised pricing.')
    expect(t.req.researchContext).toBeUndefined()
    expect(t.applied.at(-1)?.map((e) => e.sourceId)).toEqual(['memory-document'])
  })

  /** One tool answers at once, the other only when it is stopped. */
  const oneQuickOneSlow = (_prompt: string, signal?: AbortSignal, onFound?: (found: Gathered) => void) => {
    onFound?.(gathered)
    return new Promise<Gathered>((resolve) =>
      signal?.addEventListener('abort', () => resolve({ blocks: [], sources: [] }))
    )
  }

  it('takes along what has arrived when the cap passes: only the slow tool is left out', async () => {
    const record = { id: 'm1', sourceId: 's1', origin: 'document' as const, text: 'synthetic server fact', revision: 1 }
    const t = setup(oneQuickOneSlow, { ready: true, recall: async () => ({ status: 'found', value: [record] }) })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP - 1)
    expect(t.dispatch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.brainContext).toContain('Maria promised pricing.')
    expect(t.req.brainContext).toContain('synthetic server fact')
    expect(t.req.researchContext).toContain('synthetic wiki hit')
    expect(t.applied.at(-1)?.map((e) => e.sourceId)).toEqual(['memory-document', 'memory-document', 'mcp-fake-search'])
  })

  it('a recall that hangs does not take what the tools found with it', async () => {
    const t = setup(async () => gathered, { ready: true, recall: () => new Promise<never>(() => {}) })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)

    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.brainContext).toBe('Maria promised pricing.')
    expect(t.applied.at(-1)?.map((e) => e.sourceId)).toEqual(['memory-document', 'mcp-fake-search'])
  })

  it('asks the tools once: a refresh and a later attempt use what the first attempt got, and do not wait again', async () => {
    const gather = vi.fn(oneQuickOneSlow)
    const t = setup(gather)
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)
    expect(t.dispatch).toHaveBeenCalledTimes(1)

    expect(t.brain.refresh()).toBeUndefined() // Dust refreshes its context right before it sends
    expect(t.req.researchContext).toContain('synthetic wiki hit')

    t.brain.dispatch(undefined, t.dispatch, 10_000) // the command-line AI failed, another AI takes over
    await vi.advanceTimersByTimeAsync(0)
    expect(t.dispatch).toHaveBeenCalledTimes(2)
    expect(t.req.researchContext).toContain('synthetic wiki hit')
    expect(gather).toHaveBeenCalledTimes(1)
  })

  it('keeps what had arrived when the tools fail, and counts each find once', async () => {
    const fails = setup(async (_prompt, _signal, onFound) => {
      onFound?.(gathered)
      throw new Error('synthetic failure')
    })
    fails.brain.dispatch(undefined, fails.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(0)
    expect(fails.dispatch).toHaveBeenCalledTimes(1)
    expect(fails.applied.at(-1)?.map((e) => e.sourceId)).toEqual(['mcp-fake-search'])

    const works = setup(async (_prompt, _signal, onFound) => {
      onFound?.(gathered)
      return gathered
    })
    works.brain.dispatch(undefined, works.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(0)
    expect(works.applied.at(-1)?.map((e) => e.sourceId)).toEqual(['mcp-fake-search'])
  })

  it('still sends no context when the file proof has not settled by the cap', async () => {
    vi.mocked(areBrainContextRecordsCurrent).mockImplementationOnce(() => new Promise<boolean>(() => {}))
    const t = setup(() => new Promise<Gathered>(() => {}), { ready: true })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)

    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(t.req.brainContext).toBeUndefined()
    expect(t.req.researchContext).toBeUndefined()
    expect(t.applied.at(-1)).toEqual([])
  })

  it('says that notes were left out only while that is true for the attempt that answers', async () => {
    vi.mocked(areBrainContextRecordsCurrent).mockImplementationOnce(() => new Promise<boolean>(() => {}))
    const t = setup(async () => gathered, { ready: true })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)
    expect(t.brain.cut()).toBe(true)

    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.dispatch).toHaveBeenCalledTimes(2)
    expect(t.req.brainContext).toContain('Maria promised pricing.')
    expect(t.brain.cut()).toBe(false)
  })

  it('takes the word back when the notes join before the message is built, as with Dust', async () => {
    vi.mocked(areBrainContextRecordsCurrent).mockImplementationOnce(() => new Promise<boolean>(() => {}))
    const t = setup(async () => gathered, { ready: true })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)
    const told: boolean[] = []
    t.brain.report(() => told.push(t.brain.cut()))

    await t.brain.refresh()
    expect(t.req.brainContext).toContain('Maria promised pricing.')
    expect(told).toEqual([true, false])
  })

  it('aborts the research fan-out once the dispatch went out without it', async () => {
    let signal: AbortSignal | undefined
    const t = setup((_prompt, s) => {
      signal = s
      return new Promise<Gathered>(() => {})
    })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP - 1)
    expect(signal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(signal?.aborted).toBe(true)
  })

  it('keeps waiting for the lookups when no cap is given', async () => {
    const t = setup(() => new Promise<Gathered>(() => {}))
    t.brain.dispatch(undefined, t.dispatch)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.dispatch).not.toHaveBeenCalled()
  })

  it('does not report a recall failure that lands after the dispatch already went out', async () => {
    let fail: (err: unknown) => void = () => {}
    const t = setup(() => new Promise<Gathered>(() => {}), {
      recall: () => new Promise<never>((_resolve, reject) => (fail = reject))
    })
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP)
    expect(t.dispatch).toHaveBeenCalledTimes(1)

    fail(new Error('recall down'))
    await vi.advanceTimersByTimeAsync(0)

    expect(t.onError).not.toHaveBeenCalled()
    expect(t.dispatch).toHaveBeenCalledTimes(1)
  })

  it('still reports a recall failure that lands inside the cap', async () => {
    const err = new Error('recall down')
    const t = setup(async () => gathered, { recall: () => Promise.reject(err) })
    t.brain.dispatch(undefined, t.dispatch, CAP)

    await vi.advanceTimersByTimeAsync(0)
    expect(t.onError).toHaveBeenCalledWith(err)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
  })
})

describe('one ask waits at most one cap across the brain read and the dispatch', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
  afterEach(() => vi.useRealTimers())

  /** The ask's brain read, as main runs it: hold, then a capped read that takes `readMs`, then release. */
  const readBrain = async (t: ReturnType<typeof setup>, readMs: number): Promise<void> => {
    const hold = t.brain.hold()
    const read = raceContextWait(new Promise<string>(() => {}), CAP)
    await vi.advanceTimersByTimeAsync(readMs)
    if (readMs >= CAP) expect(await read).toBeUndefined()
    hold.release()
  }

  it('dispatches at the cap, not at twice the cap, when the brain read ran the whole cap', async () => {
    const t = setup(() => new Promise<Gathered>(() => {}))
    await readBrain(t, CAP)
    t.brain.dispatch(undefined, t.dispatch, CAP)

    await vi.advanceTimersByTimeAsync(0)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
  })

  it('asks nobody when the brain read used the whole cap', async () => {
    const gather = vi.fn(async () => gathered)
    const recall = vi.fn(async () => ({ status: 'unavailable' as const }))
    const t = setup(gather, { recall })
    await readBrain(t, CAP)
    t.brain.dispatch(undefined, t.dispatch, CAP)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
    expect(recall).not.toHaveBeenCalled()

    await t.brain.refresh()
    t.brain.dispatch(undefined, t.dispatch, CAP)
    expect(t.dispatch).toHaveBeenCalledTimes(2)
    expect(gather).not.toHaveBeenCalled()
    expect(recall).not.toHaveBeenCalled()
  })

  it('gives a later attempt the notes and the finds of the first, however long the first AI took', async () => {
    const gather = vi.fn(async () => gathered)
    const record = { id: 'm1', sourceId: 's1', origin: 'document' as const, text: 'synthetic memory', revision: 1 }
    const recall = vi.fn(async () => ({ status: 'found' as const, value: [record] }))
    const t = setup(gather, { ready: true, recall })
    vi.mocked(areBrainContextRecordsCurrent).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(true), 20))
    )
    await readBrain(t, 100)
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(20)
    expect(t.dispatch).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(30_000) // the first AI never answered
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(20)
    expect(t.dispatch).toHaveBeenCalledTimes(2)
    expect(t.req.brainContext).toContain('Maria promised pricing.')
    expect(t.req.brainContext).toContain('synthetic memory')
    expect(t.req.researchContext).toContain('synthetic wiki hit')
    expect(t.brain.cut()).toBe(false)
    expect(gather).toHaveBeenCalledTimes(1)
    expect(recall).toHaveBeenCalledTimes(1)
    vi.mocked(areBrainContextRecordsCurrent).mockImplementation(async () => true)
  })

  it('waits only for what the brain read left of the cap', async () => {
    const t = setup(() => new Promise<Gathered>(() => {}))
    await readBrain(t, 600)
    t.brain.dispatch(undefined, t.dispatch, CAP)

    await vi.advanceTimersByTimeAsync(CAP - 600 - 1)
    expect(t.dispatch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.dispatch).toHaveBeenCalledTimes(1)
  })

  it('keeps the full cap for a dispatch that had no brain read, and no cap for an uncapped one', async () => {
    const t = setup(() => new Promise<Gathered>(() => {}))
    await vi.advanceTimersByTimeAsync(5_000)
    t.brain.dispatch(undefined, t.dispatch, CAP)
    await vi.advanceTimersByTimeAsync(CAP - 1)
    expect(t.dispatch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.dispatch).toHaveBeenCalledTimes(1)

    const open = setup(() => new Promise<Gathered>(() => {}))
    await readBrain(open, CAP)
    open.brain.dispatch(undefined, open.dispatch)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(open.dispatch).not.toHaveBeenCalled()
  })
})

describe('raceContextWait', () => {
  const manualClock = () => {
    const state = { fire: () => {}, delay: -1, cancelled: false }
    const schedule = (run: () => void, delayMs: number): (() => void) => {
      state.fire = run
      state.delay = delayMs
      return () => {
        state.cancelled = true
      }
    }
    return { state, schedule }
  }
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  }
  const track = <T>(p: Promise<T>): { value: T | 'pending'; error?: unknown } => {
    const out: { value: T | 'pending'; error?: unknown } = { value: 'pending' }
    p.then(
      (v) => (out.value = v),
      (e) => (out.error = e)
    )
    return out
  }

  it('resolves undefined once the cap passes while the work is still running', async () => {
    const clock = manualClock()
    const out = track(raceContextWait(new Promise<string>(() => {}), CAP, clock.schedule))
    await settle()
    expect(clock.state.delay).toBe(CAP)
    expect(out.value).toBe('pending')

    clock.state.fire()
    await settle()
    expect(out.value).toBeUndefined()
  })

  it('returns the work result and cancels the wakeup when the work wins', async () => {
    const clock = manualClock()
    const out = track(raceContextWait(Promise.resolve('hit'), CAP, clock.schedule))
    await settle()
    expect(out.value).toBe('hit')
    expect(clock.state.cancelled).toBe(true)
  })

  it('drops a rejection that lands after the cap passed', async () => {
    const clock = manualClock()
    let fail: (err: unknown) => void = () => {}
    const out = track(raceContextWait(new Promise<string>((_r, reject) => (fail = reject)), CAP, clock.schedule))
    clock.state.fire()
    await settle()
    fail(new Error('late'))
    await settle()
    expect(out.value).toBeUndefined()
    expect(out.error).toBeUndefined()
  })

  it('passes a rejection that lands inside the cap to the caller', async () => {
    const clock = manualClock()
    const err = new Error('early')
    const out = track(raceContextWait(Promise.reject(err), CAP, clock.schedule))
    await settle()
    expect(out.error).toBe(err)
  })

  it('waits for the full result, with no wakeup, when there is no cap', async () => {
    const clock = manualClock()
    let finish: (v: string) => void = () => {}
    const out = track(raceContextWait(new Promise<string>((resolve) => (finish = resolve)), undefined, clock.schedule))
    await settle()
    expect(clock.state.delay).toBe(-1)
    expect(out.value).toBe('pending')
    finish('late hit')
    await settle()
    expect(out.value).toBe('late hit')
  })
})
