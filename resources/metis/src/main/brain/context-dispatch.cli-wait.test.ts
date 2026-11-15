import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { contextRecord, quoteAsData } from '@shared/context-authority'
import type { ContextManifestEntry } from '@shared/context-manifest'
import { contextWaitCapMs, createBrainContextDispatch } from './context-dispatch'
import { areBrainContextRecordsCurrent } from './context'
import { createBrainContextEnvelope, unavailableBrainContextEnvelope, type BrainContextOwner } from './context-envelope'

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
  gather: (prompt: string, signal?: AbortSignal) => Promise<Gathered>,
  extra: { ready?: boolean; recall?: () => Promise<never> } = {}
) {
  const req: { id: string; prompt: string; transcript: string; brainContext?: string; researchContext?: string } = {
    id: 'turn-cli-wait-1',
    prompt: 'Find the synthetic roadmap',
    transcript: ''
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

  it('leaves every other provider kind and ask mode uncapped', () => {
    expect(contextWaitCapMs('openai', 'answer')).toBeUndefined()
    expect(contextWaitCapMs('anthropic', 'answer')).toBeUndefined()
    expect(contextWaitCapMs('cli', 'vision')).toBeUndefined()
    expect(contextWaitCapMs('cli', 'suggest')).toBeUndefined()
  })
})

describe('brain context dispatch with a wait cap', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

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
})
