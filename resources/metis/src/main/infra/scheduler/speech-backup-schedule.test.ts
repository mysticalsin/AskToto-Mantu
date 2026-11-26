import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_MIN_FIRST_ATTEMPT_MS, armOnce, backupBackoff } from './speech-backup-schedule'

const MIN = 60_000
const HOUR = 60 * MIN
const middle = (): number => 0.5 // jitter factor exactly 1

describe('armOnce', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fires once after the delay', () => {
    const fn = vi.fn()
    armOnce(1000, fn)
    vi.advanceTimersByTime(999)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('cancel prevents firing and is idempotent', () => {
    const fn = vi.fn()
    const cancel = armOnce(1000, fn)
    cancel()
    cancel()
    vi.advanceTimersByTime(10_000)
    expect(fn).not.toHaveBeenCalled()
  })

  it('unrefs its timer so it never holds the process open', () => {
    const unref = vi.fn()
    const spy = vi.spyOn(globalThis, 'setTimeout').mockReturnValue({ unref, hasRef: () => false } as never)
    armOnce(1000, () => undefined)
    expect(unref).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('clamps a negative or non-finite delay to zero', () => {
    const fn = vi.fn()
    armOnce(-5, fn)
    armOnce(Number.NaN, fn)
    vi.advanceTimersByTime(0)
    expect(fn).toHaveBeenCalledTimes(2)
  })
})

describe('backupBackoff', () => {
  it('walks 1m, 5m, 15m, 1h, 4h then 12h with no jitter at the midpoint', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 20].map(
      (attempt) => backupBackoff({ attempt, kind: 'offline', consecutiveTamper: 0, random: middle }).delayMs
    )
    expect(delays).toEqual([MIN, 5 * MIN, 15 * MIN, HOUR, 4 * HOUR, 12 * HOUR, 12 * HOUR, 12 * HOUR])
  })

  it('treats http and captive like offline', () => {
    for (const kind of ['http', 'captive'] as const) {
      expect(backupBackoff({ attempt: 2, kind, consecutiveTamper: 0, random: middle }).delayMs).toBe(5 * MIN)
    }
  })

  it('keeps jitter within plus or minus 20 percent', () => {
    for (const attempt of [1, 2, 3, 4, 5, 6]) {
      const base = backupBackoff({ attempt, kind: 'offline', consecutiveTamper: 0, random: middle }).delayMs as number
      const low = backupBackoff({ attempt, kind: 'offline', consecutiveTamper: 0, random: () => 0 }).delayMs
      const high = backupBackoff({ attempt, kind: 'offline', consecutiveTamper: 0, random: () => 1 }).delayMs
      expect(low).toBe(Math.round(base * 0.8))
      expect(high).toBe(Math.round(base * 1.2))
    }
  })

  it('never waits less than 4 hours after a tamper, whatever the jitter', () => {
    for (const random of [() => 0, middle, () => 1]) {
      const result = backupBackoff({ attempt: 1, kind: 'tamper', consecutiveTamper: 1, random })
      expect(result.delayMs).toBeGreaterThanOrEqual(4 * HOUR)
      expect(result.terminal).toBe(false)
    }
  })

  it('reports failed with a 12 hour cadence after 3 consecutive tampers', () => {
    const result = backupBackoff({ attempt: 3, kind: 'tamper', consecutiveTamper: 3, random: middle })
    expect(result).toEqual({ delayMs: 12 * HOUR, terminal: true })
    expect(
      backupBackoff({ attempt: 9, kind: 'tamper', consecutiveTamper: 7, random: () => 0 }).delayMs
    ).toBeGreaterThanOrEqual(Math.round(12 * HOUR * 0.8))
  })

  it('rechecks free space hourly after a disk failure, with no jitter', () => {
    expect(backupBackoff({ attempt: 4, kind: 'disk', consecutiveTamper: 0, random: () => 0 }).delayMs).toBe(HOUR)
  })

  it('schedules nothing after a policy failure or a cancel', () => {
    expect(backupBackoff({ attempt: 1, kind: 'policy', consecutiveTamper: 0, random: middle }).delayMs).toBeNull()
    expect(backupBackoff({ attempt: 1, kind: 'cancelled', consecutiveTamper: 0, random: middle }).delayMs).toBeNull()
  })

  it('exposes the 60 second floor after launch', () => {
    expect(BACKUP_MIN_FIRST_ATTEMPT_MS).toBe(60_000)
  })
})
