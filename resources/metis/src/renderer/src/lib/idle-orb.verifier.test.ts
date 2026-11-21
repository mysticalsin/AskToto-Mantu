import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  IDLE_ORB_FPS,
  REST_ORB_FPS_AMBIENT,
  REST_ORB_FPS_ENGAGED,
  createFrameLoop,
  orbFrameBudget,
  type FrameLoopDeps
} from './decorative-frame-loop'

/**
 * Verifier for idle paint cost. The oracle is the frame budget: an away resting orb paints nothing.
 * A timeout is an infrastructure error after one retry.
 */

function isTimeout(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /timed out|timeout/i.test(text)
}

async function runOwned<T>(body: () => T | Promise<T>): Promise<T> {
  try {
    return await body()
  } catch (error) {
    if (!isTimeout(error)) throw error
    try {
      return await body()
    } catch (again) {
      const detail = again instanceof Error ? again.message : String(again)
      throw new Error(`infrastructure: timeout after one retry (${detail})`)
    }
  }
}

function fakeDisplay(hz: number) {
  const vsync = 1000 / hz
  let now = 0
  let nextId = 1
  const frames = new Map<number, (time: number) => void>()
  const timers = new Map<number, { at: number; callback: () => void }>()
  const deps: FrameLoopDeps = {
    requestFrame: (callback) => {
      const id = nextId++
      frames.set(id, callback)
      return id
    },
    cancelFrame: (id) => {
      frames.delete(id)
    },
    setTimer: (callback, ms) => {
      const id = nextId++
      timers.set(id, { at: now + ms, callback })
      return id
    },
    clearTimer: (id) => {
      timers.delete(id as number)
    },
    now: () => now
  }
  const run = (until: number): void => {
    for (;;) {
      const nextVsync = (Math.floor(now / vsync + 1e-9) + 1) * vsync
      const due = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (due && due[1].at <= nextVsync && due[1].at <= until) {
        now = Math.max(now, due[1].at)
        timers.delete(due[0])
        due[1].callback()
        continue
      }
      if (nextVsync > until) break
      now = nextVsync
      const pending = [...frames.entries()]
      frames.clear()
      for (const [, callback] of pending) callback(now)
    }
    now = until
  }
  return { deps, run }
}

describe('idle orb cost', () => {
  it('this file does not skip, xfail, or todo', () => {
    const src = readFileSync(new URL(import.meta.url), 'utf8')
    expect(src).not.toMatch(/^\s*(it|test|describe)\.skip\(/m)
    expect(src).not.toMatch(/^\s*xit\(/m)
    expect(src).not.toMatch(/\.todo\(/)
  })

  it('property: an away resting orb is 0 fps for every focus flag, and a present orb keeps its budget', async () => {
    await runOwned(() => {
      for (const engaged of [true, false]) {
        expect(orbFrameBudget({ resting: true, engaged, away: true })).toBe(IDLE_ORB_FPS)
        expect(IDLE_ORB_FPS).toBe(0)
        expect(orbFrameBudget({ resting: false, engaged, away: true })).toBeNull()
      }
      expect(orbFrameBudget({ resting: true, engaged: true })).toBe(REST_ORB_FPS_ENGAGED)
      expect(orbFrameBudget({ resting: true, engaged: false })).toBe(REST_ORB_FPS_AMBIENT)
    })
  })

  it('boundary: ten seconds away requests no animation frames', () => {
    const display = fakeDisplay(120)
    const paints: number[] = []
    const loop = createFrameLoop(
      (t) => paints.push(t),
      () => IDLE_ORB_FPS,
      display.deps
    )
    loop.start()
    display.run(10_000)
    loop.stop()
    expect(paints).toEqual([])
    const css = readFileSync(new URL('../styles/effects.css', import.meta.url), 'utf8')
    expect(css).toContain('html:not(:focus-within) .aw-hidden-rainbow::before')
    expect(css).toContain('animation-play-state: paused')
  })

  it('a timeout is an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      runOwned(() => {
        calls += 1
        throw new Error('frame timed out')
      })
    ).rejects.toThrow(/infrastructure: timeout after one retry/)
    expect(calls).toBe(2)
  })
})
