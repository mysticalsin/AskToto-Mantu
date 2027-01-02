import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred, mountComponent, type Mounted } from '../../../src/renderer/src/test-helpers/hook-runtime'
import type { BrainRead } from './brainAdapter'
import { useDashboardData } from './useDashboardData'

vi.mock('react', async (original) =>
  (await import('../../../src/renderer/src/test-helpers/hook-runtime')).installHookRuntime(
    await original<typeof import('react')>()
  )
)

type Bridge = NonNullable<Window['intelligence']>

const brain = (revision: number): BrainRead => ({
  index: { revision, ingested: {}, warnings: [] },
  graph: { nodes: [], edges: [] },
  people: [],
  accounts: [],
  deals: []
})

describe('the Mantu Intelligence window reads everything once at opening', () => {
  let view: Mounted<Record<string, never>> | undefined
  let page: ReturnType<typeof useDashboardData>
  let revision = 7
  const getData = vi.fn<Bridge['getData']>()

  beforeEach(() => {
    // Date too: a failed load is asked for again by the clock.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    revision = 7
    getData.mockReset().mockImplementation(() => Promise.resolve(brain(revision)))
    const bridge: Pick<Bridge, 'getData' | 'getStatus'> = {
      getData,
      getStatus: () => Promise.resolve({ revision })
    }
    vi.stubGlobal('window', { intelligence: bridge })
  })

  afterEach(() => {
    view?.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const open = (): void => {
    view = mountComponent<Record<string, never>>(() => {
      page = useDashboardData()
      return null
    }, {})
  }

  /** Lets the status poll run for `ms`, then everything it started, the adapter's lazy import included. */
  async function pass(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
    await view?.settle()
    await vi.dynamicImportSettled()
    await view?.settle()
  }

  it('asks once and shows that answer, although status polls arrive while it runs and after', async () => {
    const first = deferred<BrainRead>()
    getData.mockImplementation(() => new Promise(() => undefined))
    getData.mockImplementationOnce(() => first.promise)
    open()
    await pass(0)
    await pass(2_000)
    await pass(2_000)
    first.resolve(brain(7))
    await pass(0)
    await pass(2_000)
    await pass(2_000)
    expect(getData).toHaveBeenCalledTimes(1)
    expect(page.loading).toBe(false)
    expect(page.data).not.toBeNull()
  })

  it('loads once more for a newer revision', async () => {
    open()
    await pass(0)
    await pass(2_000)
    revision = 8
    await pass(2_000)
    await pass(2_000)
    await pass(2_000)
    expect(getData).toHaveBeenCalledTimes(2)
  })

  it('tries a failed first load again', async () => {
    const first = deferred<BrainRead>()
    getData.mockImplementationOnce(() => first.promise)
    open()
    await pass(0)
    await pass(2_000)
    first.reject(new Error('The disk did not answer.'))
    await pass(0)
    expect(page.data).toBeNull()
    await pass(2_000)
    await pass(2_000)
    expect(getData).toHaveBeenCalledTimes(2)
    expect(page.data).not.toBeNull()
    expect(page.error).toBeNull()
  })

  it('after a second failure waits 10 s before the next load, and loads nothing more after a success', async () => {
    getData.mockImplementation(() => Promise.reject(new Error('The disk did not answer.')))
    open()
    await pass(0)
    await pass(2_000)
    expect(getData).toHaveBeenCalledTimes(2)
    for (let poll = 0; poll < 4; poll += 1) await pass(2_000)
    expect(getData).toHaveBeenCalledTimes(2)
    getData.mockImplementation(() => Promise.resolve(brain(revision)))
    await pass(2_000)
    expect(getData).toHaveBeenCalledTimes(3)
    expect(page.data).not.toBeNull()
    expect(page.error).toBeNull()
    for (let poll = 0; poll < 10; poll += 1) await pass(2_000)
    expect(getData).toHaveBeenCalledTimes(3)
  })
})
