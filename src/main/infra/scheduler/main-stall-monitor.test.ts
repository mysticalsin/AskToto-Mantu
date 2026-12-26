import { describe, expect, it, vi } from 'vitest'
import { createMainStallMonitor, type MainStallEvent } from './main-stall-monitor'

describe('createMainStallMonitor', () => {
  it('logs structured warnings above 1000ms and errors above 5000ms and tracks diagnostics', () => {
    let clock = 10_000
    let wall = 1_700_000_000_000
    let tick: (() => void) | null = null
    const cleared = vi.fn()
    const warn = vi.fn()
    const error = vi.fn()
    const events: MainStallEvent[] = []

    const monitor = createMainStallMonitor({
      now: () => clock,
      wallNow: () => wall,
      logger: { warn, error },
      onStall: (e) => events.push(e),
      setIntervalFn: (fn) => {
        tick = fn
        return { unref: vi.fn() } as unknown as ReturnType<typeof setInterval>
      },
      clearIntervalFn: cleared
    })

    monitor.start()
    expect(monitor.getDiagnostics().running).toBe(true)

    // Normal 500ms tick (0ms lag): no alert
    clock += 500
    tick!()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()

    // 1,800ms elapsed -> 1,300ms lag -> warn
    clock += 1_800
    wall += 1_800
    tick!()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      '[main-stall-monitor] main-thread stall detected',
      expect.objectContaining({ severity: 'warn', lagMs: 1_300, stallCount: 1, maxStallMs: 1_300 })
    )
    expect(error).not.toHaveBeenCalled()

    // 6,200ms elapsed -> 5,700ms lag -> error
    clock += 6_200
    wall += 6_200
    tick!()
    expect(error).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith(
      '[main-stall-monitor] severe main-thread stall detected',
      expect.objectContaining({ severity: 'error', lagMs: 5_700, stallCount: 2, maxStallMs: 5_700 })
    )

    expect(events).toHaveLength(2)
    expect(monitor.getDiagnostics()).toMatchObject({
      running: true,
      paused: false,
      stallCount: 2,
      warnStallCount: 1,
      severeStallCount: 1,
      maxStallMs: 5_700,
      lastStallMs: 5_700,
      lastStallAt: wall
    })

    monitor.stop()
    expect(cleared).toHaveBeenCalledTimes(1)
    expect(monitor.getDiagnostics().running).toBe(false)
  })

  it('ignores sleep gaps while paused and resets clock on resume', () => {
    let clock = 1_000
    let tick: (() => void) | null = null
    const warn = vi.fn()
    const error = vi.fn()

    const monitor = createMainStallMonitor({
      now: () => clock,
      logger: { warn, error },
      setIntervalFn: (fn) => {
        tick = fn
        return 1 as unknown as ReturnType<typeof setInterval>
      },
      clearIntervalFn: vi.fn()
    })

    monitor.start()
    monitor.pause()
    clock += 600_000 // 10 minutes asleep
    tick!()
    monitor.resume()
    clock += 520
    tick!()

    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(monitor.getDiagnostics().stallCount).toBe(0)
  })
})
