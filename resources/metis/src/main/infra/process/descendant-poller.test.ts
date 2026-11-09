import { describe, expect, it, vi } from 'vitest'
import { createDescendantPoller, intervalForAge } from './descendant-poller'

function harness() {
  let at = 0
  const timers: Array<{ run: () => void; ms: number; live: boolean }> = []
  const listLinks = vi.fn(async () => [{ pid: 2, ppid: 1 }])
  const poller = createDescendantPoller({
    listLinks,
    now: () => at,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true }
      timers.push(timer)
      return () => {
        timer.live = false
      }
    }
  })
  const fire = async () => {
    const timer = timers.filter((t) => t.live).pop()
    if (!timer) return
    timer.live = false
    timer.run()
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { poller, timers, listLinks, advance: (ms: number) => (at += ms), fire }
}

const tracker = () => ({ poll: vi.fn(async () => undefined) })

describe('shared descendant poller', () => {
  it('does no query and holds no timer while no stdio server is alive', async () => {
    const h = harness()
    expect(h.timers).toEqual([])
    const stop = h.poller.add(tracker())
    stop()
    expect(h.timers.filter((t) => t.live)).toEqual([])
    expect(h.listLinks).not.toHaveBeenCalled()
  })

  it('queries while a server is alive, then backs off with its age, and stops when it ends', async () => {
    const h = harness()
    const t = tracker()
    const stop = h.poller.add(t)
    await h.fire()
    expect(h.listLinks).toHaveBeenCalledTimes(1)
    expect(t.poll).toHaveBeenCalledWith([{ pid: 2, ppid: 1 }])
    expect(h.timers.at(-1)?.ms).toBe(1000)
    h.advance(20_000)
    await h.fire()
    expect(h.timers.at(-1)?.ms).toBe(2000)
    h.advance(60_000)
    await h.fire()
    expect(h.timers.at(-1)?.ms).toBe(5000)
    stop()
    expect(h.timers.filter((x) => x.live)).toEqual([])
  })

  it('lists once per tick for all live servers', async () => {
    const h = harness()
    const a = tracker()
    const b = tracker()
    h.poller.add(a)
    h.poller.add(b)
    await h.fire()
    expect(h.listLinks).toHaveBeenCalledTimes(1)
    expect(a.poll).toHaveBeenCalledTimes(1)
    expect(b.poll).toHaveBeenCalledTimes(1)
  })

  it('never overlaps: the next tick is only scheduled after the running one finishes', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let concurrent = 0
    let maxConcurrent = 0
    const timers: Array<() => void> = []
    const poller = createDescendantPoller({
      listLinks: async () => {
        concurrent += 1
        maxConcurrent = Math.max(maxConcurrent, concurrent)
        await gate
        concurrent -= 1
        return []
      },
      schedule: (run) => {
        timers.push(run)
        return () => undefined
      }
    })
    poller.add(tracker())
    timers[0]() // first tick starts and blocks on the listing
    timers[0]() // a duplicate fire while the listing runs must not start another
    await Promise.resolve()
    expect(maxConcurrent).toBe(1)
    expect(timers).toHaveLength(1)
    release()
    await vi.waitFor(() => expect(timers).toHaveLength(2))
    expect(maxConcurrent).toBe(1)
  })

  it('picks the interval from the age', () => {
    expect([0, 14_999, 15_000, 59_999, 60_000].map(intervalForAge)).toEqual([1000, 1000, 2000, 2000, 5000])
  })
})
