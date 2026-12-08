import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  pace,
  scheduleReferencedTimeout,
  scheduleTimeout,
  startInterval,
  startReferencedInterval
} from './timers'

describe('scheduler timers', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('scheduleTimeout fires after delay, clamps negative delays, and cancels cleanly', () => {
    vi.useFakeTimers()
    const fired: string[] = []

    const cancelA = scheduleTimeout(() => fired.push('a'), 50)
    scheduleTimeout(() => fired.push('clamped'), -10)
    cancelA()

    vi.advanceTimersByTime(100)
    expect(fired).toEqual(['clamped'])
  })

  it('scheduleReferencedTimeout fires and cancels cleanly', () => {
    vi.useFakeTimers()
    const fired = vi.fn()

    const cancel = scheduleReferencedTimeout(fired, 40)
    vi.advanceTimersByTime(20)
    expect(fired).not.toHaveBeenCalled()
    cancel()
    vi.advanceTimersByTime(40)
    expect(fired).not.toHaveBeenCalled()

    scheduleReferencedTimeout(fired, 25)
    vi.advanceTimersByTime(25)
    expect(fired).toHaveBeenCalledTimes(1)
  })

  it('startInterval and startReferencedInterval repeat until stopped', () => {
    vi.useFakeTimers()
    const ticks: string[] = []

    const stopUnref = startInterval(() => ticks.push('u'), 30)
    const stopRef = startReferencedInterval(() => ticks.push('r'), 30)

    vi.advanceTimersByTime(65)
    stopUnref()
    vi.advanceTimersByTime(30)
    stopRef()
    vi.advanceTimersByTime(60)

    expect(ticks).toEqual(['u', 'r', 'u', 'r', 'r'])
  })

  it('pace resolves after the requested delay', async () => {
    vi.useFakeTimers()
    let settled = false
    const pending = pace(25).then(() => {
      settled = true
    })

    vi.advanceTimersByTime(24)
    await Promise.resolve()
    expect(settled).toBe(false)

    vi.advanceTimersByTime(1)
    await pending
    expect(settled).toBe(true)
  })
})
