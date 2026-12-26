import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CURSOR_WATCH_FULL_TICK_MS,
  CURSOR_WATCH_IDLE_MS,
  CURSOR_WATCH_INTERVAL_MS,
  CURSOR_WATCH_REST_GEOMETRY_MS,
  cursorWatchSchedule
} from './cursor-watch'

afterEach(() => {
  vi.unstubAllEnvs()
})

const still = {
  cursor: { x: 4, y: 8 },
  previous: { x: 4, y: 8 },
  now: 5_000,
  lastGeometryAt: 4_900,
  dwellArmed: false
}

describe('cursor watch idle poll', () => {
  it('backs off while the pointer is still and stays on the frame poll when it moves', () => {
    expect(CURSOR_WATCH_IDLE_MS).toBeGreaterThan(CURSOR_WATCH_INTERVAL_MS)
    expect(CURSOR_WATCH_IDLE_MS).toBeLessThanOrEqual(250)
    expect(cursorWatchSchedule(still)).toEqual({ geometry: false, delayMs: CURSOR_WATCH_IDLE_MS })
    const moved = cursorWatchSchedule({ ...still, cursor: { x: 5, y: 8 } })
    expect(moved).toEqual({ geometry: true, delayMs: CURSOR_WATCH_INTERVAL_MS })
  })

  it('keeps the fast poll for a first sample and an open dwell, while keeping idle delay on a stale tick', () => {
    expect(cursorWatchSchedule({ ...still, previous: null }).delayMs).toBe(CURSOR_WATCH_INTERVAL_MS)
    expect(cursorWatchSchedule({ ...still, lastGeometryAt: still.now - CURSOR_WATCH_FULL_TICK_MS })).toEqual({
      geometry: true,
      delayMs: CURSOR_WATCH_IDLE_MS
    })
    expect(cursorWatchSchedule({ ...still, dwellArmed: true }).delayMs).toBe(CURSOR_WATCH_INTERVAL_MS)
  })

  it('stretches stationary geometry ticks when parked at rest while still waking immediately on cursor motion', () => {
    const parked = { ...still, now: 20_000, parkedAtRest: true }
    expect(cursorWatchSchedule({ ...parked, lastGeometryAt: parked.now - CURSOR_WATCH_FULL_TICK_MS })).toEqual({
      geometry: false,
      delayMs: CURSOR_WATCH_IDLE_MS
    })
    expect(cursorWatchSchedule({ ...parked, lastGeometryAt: parked.now - CURSOR_WATCH_REST_GEOMETRY_MS })).toEqual({
      geometry: true,
      delayMs: CURSOR_WATCH_IDLE_MS
    })
    expect(cursorWatchSchedule({ ...parked, lastGeometryAt: parked.now - 100, cursor: { x: 5, y: 8 } })).toEqual({
      geometry: true,
      delayMs: CURSOR_WATCH_INTERVAL_MS
    })
  })

  it('restores the 24 ms poll only for the exact kill switch', () => {
    expect(cursorWatchSchedule({ ...still, perfOff: true }).delayMs).toBe(CURSOR_WATCH_INTERVAL_MS)
    vi.stubEnv('METIS_PERF_CURSOR_WATCH_OFF', 'yes')
    expect(cursorWatchSchedule(still).delayMs).toBe(CURSOR_WATCH_IDLE_MS)
    vi.stubEnv('METIS_PERF_CURSOR_WATCH_OFF', '1')
    expect(cursorWatchSchedule(still).delayMs).toBe(CURSOR_WATCH_INTERVAL_MS)
  })

  it('does not treat a non-finite cursor as motion on macOS or Windows', () => {
    const nan = cursorWatchSchedule({ ...still, cursor: { x: Number.NaN, y: 8 } })
    expect(nan).toEqual({ geometry: false, delayMs: CURSOR_WATCH_IDLE_MS })
    const inf = cursorWatchSchedule({ ...still, cursor: { x: Number.POSITIVE_INFINITY, y: 8 } })
    expect(inf.geometry).toBe(false)
    expect(inf.delayMs).toBe(CURSOR_WATCH_IDLE_MS)
    const recovered = cursorWatchSchedule({
      ...still,
      previous: { x: Number.NaN, y: 8 },
      cursor: { x: 9, y: 8 }
    })
    expect(recovered).toEqual({ geometry: true, delayMs: CURSOR_WATCH_INTERVAL_MS })
  })

  it('rejects an empty previous point the same way as a first sample', () => {
    expect(cursorWatchSchedule({ ...still, previous: null }).geometry).toBe(true)
  })
})
