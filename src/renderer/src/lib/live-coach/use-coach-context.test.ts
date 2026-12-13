import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import { deferred, mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { useCoachContext } from './use-coach-context'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const POLL_MS = 2_000

const northwind: CoachMeetingContext = {
  kind: 'ready',
  company: 'Northwind Example',
  accountId: 'northwind-example',
  people: [],
  deals: [],
  meetings: [],
  wins: [],
  news: [],
  newsGap: null
}
const other: CoachMeetingContext = { ...northwind, company: 'Other Co', accountId: 'other-co' }

let latest: CoachMeetingContext | null
const Harness = ({ active }: { active: boolean }): null => {
  latest = useCoachContext(active)
  return null
}

let mounted: Mounted<{ active: boolean }> | null
let contextGet: ReturnType<typeof vi.fn>

async function run(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await mounted?.settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  latest = null
  mounted = null
  contextGet = vi.fn()
  vi.stubGlobal('window', { toto: { liveCoach: { contextGet } } })
})

afterEach(() => {
  mounted?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useCoachContext', () => {
  it('replaces an unavailable read with the next answer, then the next meeting', async () => {
    const answers: CoachMeetingContext[] = [{ kind: 'unavailable' }, northwind, other]
    contextGet.mockImplementation(async () => answers.shift() ?? other)
    mounted = mountComponent(Harness, { active: true })
    await mounted.settle()
    expect(latest).toEqual({ kind: 'unavailable' })
    expect(contextGet).toHaveBeenCalledTimes(1)

    await run(POLL_MS)
    expect(latest).toEqual(northwind)
    expect(contextGet).toHaveBeenCalledTimes(2)

    await run(POLL_MS)
    expect(latest).toEqual(other)
    expect(contextGet).toHaveBeenCalledTimes(3)
  })

  it('drops a late older answer after a newer company has arrived', async () => {
    const first = deferred<CoachMeetingContext>()
    const second = deferred<CoachMeetingContext>()
    const pending = [first.promise, second.promise]
    contextGet.mockImplementation(() => pending.shift() ?? second.promise)
    mounted = mountComponent(Harness, { active: true })
    await mounted.settle()
    await run(POLL_MS)
    second.resolve(other)
    await mounted.settle()
    expect(latest).toEqual(other)
    first.resolve({ kind: 'unavailable' })
    await mounted.settle()
    expect(latest).toEqual(other)
  })

  it('clears the value and stops asking when the coach goes idle', async () => {
    contextGet.mockResolvedValue({ kind: 'unavailable' })
    mounted = mountComponent(Harness, { active: true })
    await mounted.settle()
    expect(latest).toEqual({ kind: 'unavailable' })
    mounted.update({ active: false })
    await mounted.settle()
    expect(latest).toBeNull()
    const calls = contextGet.mock.calls.length
    await run(POLL_MS * 2)
    expect(contextGet.mock.calls.length).toBe(calls)
  })

  it('ignores an answer that lands after unmount', async () => {
    const gate = deferred<CoachMeetingContext>()
    contextGet.mockImplementation(() => gate.promise)
    mounted = mountComponent(Harness, { active: true })
    await mounted.settle()
    mounted.unmount()
    mounted = null
    gate.resolve(northwind)
    await vi.advanceTimersByTimeAsync(0)
    expect(latest).toBeNull()
  })

  it('bails out on structurally identical payloads without re-rendering', async () => {
    let renders = 0
    const CountingHarness = ({ active }: { active: boolean }): null => {
      renders += 1
      latest = useCoachContext(active)
      return null
    }
    contextGet.mockImplementation(async () => ({ ...northwind }))
    mounted = mountComponent(CountingHarness, { active: true })
    await mounted.settle()
    const firstRef = latest
    const rendersAfterFirst = renders
    expect(firstRef).toEqual(northwind)

    await run(POLL_MS)
    await run(POLL_MS)
    expect(contextGet).toHaveBeenCalledTimes(3)
    expect(latest).toBe(firstRef)
    expect(renders).toBe(rendersAfterFirst)
  })

  it('pauses polling while document.hidden is true and resumes on visibilitychange', async () => {
    const listeners = new Set<() => void>()
    const fakeDoc = {
      hidden: true,
      addEventListener: (_type: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => void listeners.delete(fn)
    }
    vi.stubGlobal('document', fakeDoc)
    contextGet.mockResolvedValue(northwind)
    mounted = mountComponent(Harness, { active: true })
    await mounted.settle()
    await run(POLL_MS * 2)
    expect(contextGet).not.toHaveBeenCalled()

    fakeDoc.hidden = false
    for (const fn of listeners) fn()
    await mounted.settle()
    expect(contextGet).toHaveBeenCalledTimes(1)
    expect(latest).toEqual(northwind)
  })

  it('shares one 2s poller across two active consumers in the same window', async () => {
    let secondLatest: CoachMeetingContext | null = null
    const DualHarness = ({ active }: { active: boolean }): null => {
      latest = useCoachContext(active)
      secondLatest = useCoachContext(active)
      return null
    }
    contextGet.mockResolvedValue(northwind)
    mounted = mountComponent(DualHarness, { active: true })
    await mounted.settle()
    expect(contextGet).toHaveBeenCalledTimes(1)
    expect(latest).toEqual(northwind)
    expect(secondLatest).toEqual(northwind)

    await run(POLL_MS)
    expect(contextGet).toHaveBeenCalledTimes(2)
  })
})
