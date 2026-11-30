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
})
