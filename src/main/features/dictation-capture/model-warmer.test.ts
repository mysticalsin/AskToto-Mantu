import { describe, expect, it, vi } from 'vitest'
import { createModelWarmer } from './model-warmer'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup(over: { ready?: boolean; fail?: boolean } = {}) {
  let clock = 1_000
  const warmup = vi.fn(async () => {
    if (over.fail) throw new Error('boom')
  })
  const ready = vi.fn(async () => over.ready ?? true)
  const warmer = createModelWarmer({ ready, warmup, now: () => clock, recheckMs: 60_000 })
  return { warmer, warmup, ready, advance: (ms: number) => void (clock += ms) }
}

describe('model warmer', () => {
  it('loads the model once for a burst of calls', async () => {
    const t = setup()
    t.warmer.warm()
    t.warmer.warm()
    t.warmer.warm()
    await flush()
    expect(t.warmup).toHaveBeenCalledTimes(1)
  })

  it('never starts a download: a model that is not on disk is not warmed', async () => {
    const t = setup({ ready: false })
    t.warmer.warm()
    await flush()
    expect(t.warmup).not.toHaveBeenCalled()
  })

  it('skips a model it just confirmed loaded, and asks again after the recheck window', async () => {
    const t = setup()
    t.warmer.warm()
    await flush()
    t.advance(10_000)
    t.warmer.warm()
    await flush()
    expect(t.warmup).toHaveBeenCalledTimes(1)
    t.advance(60_000)
    t.warmer.warm()
    await flush()
    expect(t.warmup).toHaveBeenCalledTimes(2)
  })

  it('a failed warmup never throws into the key path and may be retried at once', async () => {
    const t = setup({ fail: true })
    expect(() => t.warmer.warm()).not.toThrow()
    await flush()
    t.warmer.warm()
    await flush()
    expect(t.warmup).toHaveBeenCalledTimes(2)
  })
})
