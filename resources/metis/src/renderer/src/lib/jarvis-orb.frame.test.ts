/**
 * Idle Jarvis cadence. Fake timers advance one second of a 120 Hz vsync.
 * The resting focused budget is 60 fps. Reduced motion paints nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFrameLoop, orbFrameBudget } from './decorative-frame-loop'

function countFrames(fps: () => number | null): number {
  let now = 0
  const paints: number[] = []
  const frames: Array<(time: number) => void> = []
  const loop = createFrameLoop(
    () => {
      paints.push(1)
    },
    fps,
    {
      requestFrame: (cb) => {
        frames.push(cb)
        return frames.length
      },
      cancelFrame: () => {
        frames.length = 0
      },
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => now
    }
  )
  loop.start()
  for (let step = 0; step < 120; step++) {
    now += 1000 / 120
    vi.advanceTimersByTime(1000 / 120)
    const due = frames.splice(0)
    for (const cb of due) cb(now)
  }
  loop.stop()
  return paints.length
}

describe('jarvis idle frame budget', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('paints about 60 frames in one focused idle second, not one per 120 Hz vsync', () => {
    vi.useFakeTimers()
    const paints = countFrames(() => orbFrameBudget({ resting: true, engaged: true, away: false }))
    expect(paints).toBeGreaterThanOrEqual(50)
    expect(paints).toBeLessThanOrEqual(70)
  })

  it('paints no frames while reduced motion rests the orb', () => {
    vi.useFakeTimers()
    const paints = countFrames(() => 0)
    expect(paints).toBe(0)
  })
})
