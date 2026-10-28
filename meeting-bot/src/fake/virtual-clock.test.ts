import { describe, expect, it } from 'vitest'
import { VirtualClock } from './virtual-clock'

describe('VirtualClock', () => {
  it('fires timeouts and intervals in order and moves time only on advance', async () => {
    const c = new VirtualClock(1_000)
    const log: string[] = []
    c.setTimeout(() => log.push(`b@${c.now()}`), 500)
    c.setTimeout(() => log.push(`a@${c.now()}`), 200)
    const stop = c.setInterval(() => log.push(`i@${c.now()}`), 300)
    expect(c.now()).toBe(1_000)
    await c.advance(700)
    expect(log).toEqual(['a@1200', 'i@1300', 'b@1500', 'i@1600'])
    stop()
    await c.advance(1_000)
    expect(log).toHaveLength(4)
    expect(c.now()).toBe(2_700)
  })

  it('cancels timers and lets a timer schedule another for the same instant', async () => {
    const c = new VirtualClock()
    const log: string[] = []
    const cancel = c.setTimeout(() => log.push('never'), 10)
    cancel()
    c.setTimeout(() => c.setTimeout(() => log.push('chained'), 0), 5)
    await c.advance(10)
    expect(log).toEqual(['chained'])
    expect(c.pending()).toBe(0)
  })

  it('drains awaited chains between timers', async () => {
    const c = new VirtualClock()
    const seen: number[] = []
    c.setTimeout(() => {
      void Promise.resolve().then(() => seen.push(c.now()))
    }, 100)
    await c.advance(200)
    expect(seen).toEqual([100])
  })

  it('waits for tracked real I/O before it moves time, so a slow host cannot strand a chain of timers', async () => {
    const c = new VirtualClock(0)
    const log: string[] = []
    // Real work that takes longer than one event-loop turn (the Operator handler's crypto and database calls do),
    // then schedules the next timer. A single setImmediate drain would end advance() before this timer exists.
    const slow = c.track(
      new Promise<void>((resolve) =>
        setTimeout(() => {
          c.setTimeout(() => log.push(`next@${c.now()}`), 100)
          resolve()
        }, 25)
      )
    )
    await c.advance(1_000)
    await slow
    expect(log).toEqual(['next@100'])
  })

  it('does not hang when a tracked operation rejects', async () => {
    const c = new VirtualClock(0)
    const failed = c.track(Promise.reject(new Error('operator down')))
    await expect(failed).rejects.toThrow('operator down')
    await c.advance(10)
    expect(c.now()).toBe(10)
  })
})
