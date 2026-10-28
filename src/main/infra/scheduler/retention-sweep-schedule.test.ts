import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RETENTION_SWEEP_CONTINUE_MS,
  RETENTION_SWEEP_FIRST_RUN_MS,
  RETENTION_SWEEP_INTERVAL_MS,
  startRetentionSweepSchedule
} from './retention-sweep-schedule'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('retention sweep schedule (FF-14: the timer lives in the scheduler)', () => {
  it('first run after the start-up delay, then every interval', async () => {
    const run = vi.fn(async () => ({ more: false }))
    const sched = startRetentionSweepSchedule(run)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_FIRST_RUN_MS - 1)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_INTERVAL_MS - 1)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    sched.stop()
  })

  it('continues sooner while a run reports more waiting work', async () => {
    const results = [{ more: true }, { more: true }, { more: false }]
    const run = vi.fn(async () => results.shift() ?? { more: false })
    const sched = startRetentionSweepSchedule(run)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_FIRST_RUN_MS)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_CONTINUE_MS)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_CONTINUE_MS)
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_CONTINUE_MS * 5)
    expect(run).toHaveBeenCalledTimes(3) // idle again: next is a full interval away
    sched.stop()
  })

  it('a failing run does not break the chain', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ more: false })
    const sched = startRetentionSweepSchedule(run)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_FIRST_RUN_MS)
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_INTERVAL_MS)
    expect(run).toHaveBeenCalledTimes(2)
    sched.stop()
  })

  it('runSoon runs on the next turn, never concurrently with a run, and stop cancels everything', async () => {
    let release: (v: { more: boolean }) => void = () => {}
    const run = vi.fn(() => new Promise<{ more: boolean }>((resolve) => (release = resolve)))
    const sched = startRetentionSweepSchedule(run)
    sched.runSoon()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    sched.runSoon()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1) // still running: the second request does not start another
    release({ more: false })
    await vi.advanceTimersByTimeAsync(0)
    sched.stop()
    await vi.advanceTimersByTimeAsync(RETENTION_SWEEP_INTERVAL_MS * 2)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('holds no timer after stop (vitest would report a pending timer)', () => {
    const sched = startRetentionSweepSchedule(async () => ({ more: false }))
    sched.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
})
