import { describe, expect, it } from 'vitest'
import { backoffHoldMs, idleWaitMs } from './idle-backoff'

describe('idleWaitMs', () => {
  it('doubles per unchanged look and stops at 60s', () => {
    expect([0, 1, 2, 3, 20].map((n) => idleWaitMs(10_000, n))).toEqual([10_000, 20_000, 40_000, 60_000, 60_000])
    expect([0, 1, 2].map((n) => idleWaitMs(20_000, n))).toEqual([20_000, 40_000, 60_000])
  })
})

describe('backoffHoldMs', () => {
  it('keeps the hold for one unchanged look, then never serves text older than the base wait', () => {
    expect(backoffHoldMs(12_000, 20_000, 1, 12_000)).toBe(12_000)
    expect(backoffHoldMs(24_000, 20_000, 2, 12_000)).toBe(8_000)
    expect(backoffHoldMs(30_000, 10_000, 3, 12_000)).toBe(0)
  })
})
