import { describe, expect, it } from 'vitest'
import { createSpeechDownloadRetry, type SpeechDownloadRetryDeps } from './speech-download-retry'

const MINUTE = 60_000

function harness() {
  const world = {
    now: 0,
    online: true,
    meeting: false,
    weak: true,
    missing: true,
    attempts: [] as number[],
    returned: 0
  }
  let next: (() => void) | null = null
  let finish: (() => void) | null = null
  let hold = false
  const deps: SpeechDownloadRetryDeps = {
    missing: async () => world.missing,
    attempt: async () => {
      world.attempts.push(world.now / MINUTE)
      if (hold) await new Promise<void>((resolve) => (finish = resolve))
    },
    online: () => world.online,
    onBackOnline: () => {
      world.returned += 1
    },
    captureActive: () => world.meeting,
    weak: () => world.weak,
    now: () => world.now,
    arm: (_ms, fn) => {
      next = fn
      return () => {
        next = null
      }
    }
  }
  const retry = createSpeechDownloadRetry(deps)
  /** Advances the clock in the retry's own tick steps. */
  const run = async (minutes: number): Promise<void> => {
    for (const end = world.now + minutes * MINUTE; world.now < end; ) {
      world.now += 15_000
      const fn = next
      next = null
      fn?.()
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return { world, retry, run, holdAttempts: () => (hold = true), release: () => finish?.() }
}

describe('a model download that failed is tried again while Métis runs', () => {
  it('waits 1, 5, 15 and then 30 minutes between attempts', async () => {
    const h = harness()
    h.retry.start()
    await h.run(90)
    expect(h.world.attempts).toEqual([1, 6, 21, 51, 81])
  })

  it('stops asking once the model is there, and starts over at 1 minute for a later failure', async () => {
    const h = harness()
    h.retry.start()
    await h.run(7)
    h.world.missing = false
    await h.run(30)
    expect(h.world.attempts).toEqual([1, 6])
    h.world.missing = true
    const from = h.world.now / MINUTE
    await h.run(3)
    expect(h.world.attempts[2]).toBeLessThanOrEqual(from + 2)
  })

  it('tries at once when the network comes back, and waits while it is away', async () => {
    const h = harness()
    h.world.online = false
    h.retry.start()
    await h.run(60)
    expect(h.world.attempts).toEqual([])
    h.world.online = true
    await h.run(0.25)
    expect(h.world.attempts).toEqual([60.25])
    expect(h.world.returned).toBe(1)
  })

  it('never downloads during a meeting on a weak PC, and does right after it', async () => {
    const h = harness()
    h.world.meeting = true
    h.retry.start()
    await h.run(20)
    expect(h.world.attempts).toEqual([])
    h.world.meeting = false
    await h.run(0.25)
    expect(h.world.attempts).toEqual([20.25])
  })

  it('keeps trying during a meeting on a PC that is not weak', async () => {
    const h = harness()
    h.world.meeting = true
    h.world.weak = false
    h.retry.start()
    await h.run(2)
    expect(h.world.attempts).toEqual([1])
  })

  it('never runs two attempts at once', async () => {
    const h = harness()
    h.holdAttempts()
    h.retry.start()
    await h.run(60)
    expect(h.world.attempts).toEqual([1])
    h.release()
  })
})
