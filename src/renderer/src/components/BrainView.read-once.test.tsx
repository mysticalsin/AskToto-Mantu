import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainRead } from '@shared/brain'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { deferred, mountComponent, type Mounted } from '../test-helpers/hook-runtime'
import { BrainView } from './BrainView'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const brain = (revision: number): BrainRead =>
  ({
    meetings: [],
    people: [],
    accounts: [],
    deals: [],
    decisions: {},
    graph: { nodes: [], edges: [] },
    index: { revision, ingested: {}, warnings: [] }
  }) as unknown as BrainRead

describe('the Intelligence tab reads everything once at opening', () => {
  let view: Mounted<Parameters<typeof BrainView>[0]> | undefined
  let revision = 1
  const brainRead = vi.fn<() => Promise<BrainRead>>()
  const recallList = vi.fn(() => Promise.resolve([]))

  beforeEach(() => {
    // Date too: a failed read is asked for again by the clock.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    revision = 1
    brainRead.mockReset().mockImplementation(() => Promise.resolve(brain(revision)))
    recallList.mockClear()
    vi.stubGlobal('document', { hidden: false, addEventListener: () => {}, removeEventListener: () => {} })
    vi.stubGlobal('window', {
      toto: {
        brainRead,
        brainStatus: () => Promise.resolve({ meetings: 1, revision }),
        recallList,
        brainAttention: () => Promise.resolve({ items: [] }),
        getSettings: () => Promise.resolve(DEFAULT_SETTINGS)
      }
    })
  })

  afterEach(() => {
    view?.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /** Lets the status poll run for `ms`, then everything it started. */
  async function pass(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
    await view?.settle()
  }

  it('reads the dashboard and the meeting list once, although the status answers first', async () => {
    const first = deferred<BrainRead>()
    brainRead.mockImplementationOnce(() => first.promise)
    view = mountComponent(BrainView, { onBack: () => undefined })
    await pass(0)
    await pass(2_000)
    first.resolve(brain(1))
    await pass(0)
    await pass(2_000)
    await pass(2_000)
    expect(brainRead).toHaveBeenCalledTimes(1)
    expect(recallList).toHaveBeenCalledTimes(1)
  })

  it('reads once more when a later status names a newer revision', async () => {
    view = mountComponent(BrainView, { onBack: () => undefined })
    await pass(0)
    expect(brainRead).toHaveBeenCalledTimes(1)
    revision = 2
    await pass(2_000)
    await pass(2_000)
    await pass(2_000)
    expect(brainRead).toHaveBeenCalledTimes(2)
  })

  it('asks again by itself after a failed read, then every 10 s until one succeeds', async () => {
    const first = deferred<BrainRead>()
    brainRead.mockImplementation(() => Promise.reject(new Error('The disk did not answer.')))
    brainRead.mockImplementationOnce(() => first.promise)
    view = mountComponent(BrainView, { onBack: () => undefined })
    await pass(0)
    first.reject(new Error('The disk did not answer.'))
    await pass(0)
    // The first status asks once more at once; that read fails too.
    expect(brainRead).toHaveBeenCalledTimes(2)
    for (let poll = 0; poll < 4; poll += 1) await pass(2_000)
    expect(brainRead).toHaveBeenCalledTimes(2)
    brainRead.mockImplementation(() => Promise.resolve(brain(revision)))
    await pass(2_000)
    expect(brainRead).toHaveBeenCalledTimes(3)
    for (let poll = 0; poll < 10; poll += 1) await pass(2_000)
    expect(brainRead).toHaveBeenCalledTimes(3)
  })
})
