/**
 * Lane L2 (idle and in-meeting motion cost). Every composited frame of the transparent overlay costs GPU-process
 * CPU, so an orb gets the full rate only while an answer is being produced, a calm rate while it waits
 * (listening, loading), a slow rate at rest and none while hidden.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  CALM_ORB_FPS,
  CALM_ORB_FPS_LOW_TIER,
  ORB_FPS_LOW_TIER_ACTIVE,
  ORB_FPS_MAX,
  createFrameLoop,
  jarvisLoopFps,
  orbFrameBudget,
  type FrameLoopDeps
} from './decorative-frame-loop'
import { createOrbLoopController, setOverlayHidden } from './orb-motion'

const off = {} // no kill switch
const roomy = { lowSpecHardware: false }

/** A 120 Hz display whose vsync and timers run on one fake clock. */
function display(): { deps: FrameLoopDeps; run(ms: number): void } {
  let now = 0
  let id = 0
  const frames = new Map<number, (t: number) => void>()
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    deps: {
      requestFrame: (fn) => (frames.set(++id, fn), id),
      cancelFrame: (h) => void frames.delete(h),
      setTimer: (fn, ms) => (timers.set(++id, { at: now + ms, fn }), id),
      clearTimer: (h) => void timers.delete(h as number),
      now: () => now
    },
    run(ms) {
      const end = now + ms
      for (let vsync = now + 1000 / 120; vsync <= end; vsync += 1000 / 120) {
        now = vsync
        for (const [key, timer] of [...timers]) {
          if (timer.at <= now) {
            timers.delete(key)
            timer.fn()
          }
        }
        const due = [...frames.values()]
        frames.clear()
        for (const fn of due) fn(now)
      }
    }
  }
}

describe('orb cadence by what the app is doing', () => {
  afterEach(() => setOverlayHidden(false))

  it('rests slowly, never frozen, on every tier', () => {
    for (const deviceTier of ['ultra-low-end', 'low-end', 'mid-range', 'high-end'] as const) {
      for (const engaged of [true, false]) {
        const fps = orbFrameBudget({ resting: true, engaged, deviceTier, ...roomy }, off)
        expect(fps).toBeGreaterThan(0)
        expect(fps).toBeLessThanOrEqual(deviceTier.endsWith('low-end') ? 8 : 15)
      }
      expect(jarvisLoopFps('idle', off, false, deviceTier)).toBeLessThanOrEqual(15)
    }
  })

  it('waits at the calm rate while listening', () => {
    const listening = { resting: false, calm: true, engaged: true, ...roomy }
    expect(CALM_ORB_FPS).toBeLessThanOrEqual(20)
    expect(CALM_ORB_FPS_LOW_TIER).toBeLessThanOrEqual(10)
    expect(orbFrameBudget({ ...listening, deviceTier: 'high-end' }, off)).toBe(CALM_ORB_FPS)
    expect(orbFrameBudget({ ...listening, deviceTier: 'low-end' }, off)).toBe(CALM_ORB_FPS_LOW_TIER)
    expect(jarvisLoopFps('listening', off, false, 'high-end')).toBe(CALM_ORB_FPS)
    expect(jarvisLoopFps('listening', off, false, 'low-end')).toBe(CALM_ORB_FPS_LOW_TIER)
  })

  it('runs at full rate while an answer is produced, capped on a low tier', () => {
    expect(orbFrameBudget({ resting: false, engaged: true, deviceTier: 'high-end' }, off)).toBe(ORB_FPS_MAX)
    expect(orbFrameBudget({ resting: false, engaged: true, deviceTier: 'low-end' }, off)).toBe(ORB_FPS_LOW_TIER_ACTIVE)
    expect(jarvisLoopFps('thinking', off, false, 'high-end')).toBe(ORB_FPS_MAX)
    expect(jarvisLoopFps('speaking', off, false, 'low-end')).toBe(ORB_FPS_LOW_TIER_ACTIVE)
  })

  it('a loop paints at the resting rate, speeds up for an answer and stops when hidden', () => {
    const screen = display()
    let resting = true
    let paints = 0
    const loop = createFrameLoop(
      () => void (paints += 1),
      () => orbFrameBudget({ resting, engaged: true, deviceTier: 'high-end', ...roomy }, off),
      screen.deps
    )
    const controller = createOrbLoopController(loop, {
      animate: true,
      documentHidden: () => false,
      onScreen: () => true
    })
    controller.sync()
    screen.run(1000)
    expect(paints).toBeLessThanOrEqual(16)
    expect(paints).toBeGreaterThanOrEqual(10)

    resting = false
    const beforeAnswer = paints
    screen.run(1000)
    expect(paints - beforeAnswer).toBeGreaterThanOrEqual(100)

    setOverlayHidden(true)
    const atHide = paints
    screen.run(1000)
    expect(paints).toBe(atHide)
    controller.dispose()
    loop.stop()
  })
})
