import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFrameLoop, orbFrameBudget, type FrameLoopDeps } from './decorative-frame-loop'
import {
  ORB_REDUCED_MOTION_SCALE,
  createDeferredPaint,
  createOrbClock,
  createOrbLoopController,
  overlayHidden,
  orbClockSeconds,
  orbLoopRuns,
  orbMotionScale,
  prefersReducedMotion,
  setOverlayHidden,
  subscribeOverlayHidden,
  subscribeReducedMotion
} from './orb-motion'

type Listener = (event: { matches: boolean }) => void

function fakeMatchMedia(initial: boolean, legacy = false) {
  const listeners = new Set<Listener>()
  const mql = {
    matches: initial,
    media: '(prefers-reduced-motion: reduce)',
    ...(legacy
      ? {
          addListener: (l: Listener) => listeners.add(l),
          removeListener: (l: Listener) => listeners.delete(l)
        }
      : {
          addEventListener: (_type: string, l: Listener) => listeners.add(l),
          removeEventListener: (_type: string, l: Listener) => listeners.delete(l)
        })
  }
  const mm = vi.fn(() => mql) as unknown as typeof matchMedia
  const flip = (next: boolean): void => {
    mql.matches = next
    for (const l of listeners) l({ matches: next })
  }
  return { mm, flip, listeners }
}

describe('orbLoopRuns: orbs animate by default (owner: "the orbs don\'t seem to have the animations")', () => {
  it('a visible, on-screen orb runs; focus, input idleness and the decorative gate are not inputs', () => {
    expect(orbLoopRuns({ animate: true, hidden: false, onScreen: true })).toBe(true)
  })

  it('the resting Circle in an unfocused overlay still gets a real frame budget', () => {
    // Round-7 QA over CDP: visible, focused, reduced-motion false, html.metis-decor-paused, canvas unchanged for 1.5 s.
    expect(orbLoopRuns({ animate: true, hidden: false, onScreen: true })).toBe(true)
    expect(orbFrameBudget({ resting: true, engaged: false })).toBeGreaterThan(0)
  })

  it('pauses only when hidden, off-screen, or a picker card that is not selected', () => {
    expect(orbLoopRuns({ animate: true, hidden: true, onScreen: true })).toBe(false)
    expect(orbLoopRuns({ animate: true, hidden: false, onScreen: false })).toBe(false)
    expect(orbLoopRuns({ animate: false, hidden: false, onScreen: true })).toBe(false)
  })
})

describe('reduced motion: gentle, never frozen', () => {
  it('full speed by default; OS reduce slows the clock but keeps it moving', () => {
    expect(orbMotionScale(false)).toBe(1)
    expect(orbMotionScale(true)).toBe(ORB_REDUCED_MOTION_SCALE)
    expect(ORB_REDUCED_MOTION_SCALE).toBeGreaterThan(0)
    expect(ORB_REDUCED_MOTION_SCALE).toBeLessThan(1)
  })

  it('the orb clock advances with wall time in both modes, slower under reduce', () => {
    const fullA = orbClockSeconds(1000, 1.5, false)
    const fullB = orbClockSeconds(2000, 1.5, false)
    const calmA = orbClockSeconds(1000, 1.5, true)
    const calmB = orbClockSeconds(2000, 1.5, true)
    expect(fullB - fullA).toBeCloseTo(1.5)
    expect(calmB).toBeGreaterThan(calmA)
    expect(calmB - calmA).toBeCloseTo(1.5 * ORB_REDUCED_MOTION_SCALE)
  })

  it('reduced-motion defaults to false unless the OS says so, and never throws', () => {
    expect(prefersReducedMotion(undefined)).toBe(false)
    expect(prefersReducedMotion(fakeMatchMedia(false).mm)).toBe(false)
    expect(prefersReducedMotion(fakeMatchMedia(true).mm)).toBe(true)
    const throwing = (() => {
      throw new Error('no media')
    }) as unknown as typeof matchMedia
    expect(prefersReducedMotion(throwing)).toBe(false)
  })

  it('follows a live OS change and unsubscribes cleanly (modern and legacy MediaQueryList)', () => {
    for (const legacy of [false, true]) {
      const { mm, flip, listeners } = fakeMatchMedia(false, legacy)
      const seen: boolean[] = []
      const off = subscribeReducedMotion((reduced) => seen.push(reduced), mm)
      flip(true)
      flip(false)
      expect(seen).toEqual([true, false])
      off()
      expect(listeners.size).toBe(0)
    }
    expect(() => subscribeReducedMotion(() => undefined, undefined)()).not.toThrow()
  })
})

/** A 60 Hz display with a deterministic clock. */
function fakeDisplay() {
  const vsync = 1000 / 60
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
  const run = (ms: number): void => {
    const until = now + ms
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
  return { deps, run, pending: () => frames.size + timers.size }
}

describe('overlay hidden (main signal; backgroundThrottling keeps document.visibilityState "visible")', () => {
  afterEach(() => setOverlayHidden(false))

  it('hidden overlay means 0 orb frames; shown again means the loop resumes', () => {
    const display = fakeDisplay()
    let paints = 0
    const loop = createFrameLoop(
      () => {
        paints += 1
      },
      () => orbFrameBudget({ resting: true, engaged: true }, { envValue: '1' }),
      display.deps
    )
    const controller = createOrbLoopController(loop, {
      animate: true,
      documentHidden: () => false,
      onScreen: () => true
    })
    controller.sync()
    display.run(1000)
    expect(paints).toBeGreaterThanOrEqual(58)

    setOverlayHidden(true)
    const atHide = paints
    display.run(2000)
    expect(paints).toBe(atHide)
    expect(display.pending()).toBe(0)

    setOverlayHidden(false)
    display.run(1000)
    expect(paints - atHide).toBeGreaterThanOrEqual(58)
    controller.dispose()
  })

  it('a disposed controller no longer follows the signal', () => {
    const loop = { start: vi.fn(), stop: vi.fn() }
    const controller = createOrbLoopController(loop, {
      animate: true,
      documentHidden: () => false,
      onScreen: () => true
    })
    controller.dispose()
    setOverlayHidden(true)
    setOverlayHidden(false)
    expect(loop.start).not.toHaveBeenCalled()
    expect(loop.stop).not.toHaveBeenCalled()
  })

  it('the document-hidden and off-screen pauses still apply alongside the overlay signal', () => {
    const loop = { start: vi.fn(), stop: vi.fn() }
    let docHidden = true
    const controller = createOrbLoopController(loop, {
      animate: true,
      documentHidden: () => docHidden,
      onScreen: () => true
    })
    controller.sync()
    expect(loop.stop).toHaveBeenCalledTimes(1)
    docHidden = false
    controller.sync()
    expect(loop.start).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('connects to the preload bridge once and follows it', () => {
    const listeners = new Set<(visible: boolean) => void>()
    const bridge = {
      onChange: vi.fn((cb: (visible: boolean) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      })
    }
    const seen: boolean[] = []
    const offA = subscribeOverlayHidden((hidden) => seen.push(hidden), bridge)
    const offB = subscribeOverlayHidden(() => undefined, bridge)
    expect(bridge.onChange).toHaveBeenCalledTimes(1)
    for (const cb of listeners) cb(false)
    expect(overlayHidden()).toBe(true)
    for (const cb of listeners) cb(true)
    expect(overlayHidden()).toBe(false)
    expect(seen).toEqual([true, false])
    offA()
    offB()
  })
})

describe('orb clock: a live reduced-motion toggle carries the phase over (no jump)', () => {
  it('starts on the same pose as the first frame (orbClockSeconds at mount)', () => {
    const clock = createOrbClock(1.5, false, 4000)
    expect(clock.seconds(4000)).toBeCloseTo(orbClockSeconds(4000, 1.5, false))
    const calm = createOrbClock(1.5, true, 4000)
    expect(calm.seconds(4000)).toBeCloseTo(orbClockSeconds(4000, 1.5, true))
  })

  it('a toggle changes only the rate from that instant, never the current phase', () => {
    const clock = createOrbClock(2, false, 10_000)
    const before = clock.seconds(20_000)
    clock.setReduced(true, 20_000)
    expect(clock.seconds(20_000)).toBeCloseTo(before)
    expect(clock.seconds(21_000) - clock.seconds(20_000)).toBeCloseTo(2 * ORB_REDUCED_MOTION_SCALE)
    const mid = clock.seconds(30_000)
    clock.setReduced(false, 30_000)
    expect(clock.seconds(30_000)).toBeCloseTo(mid)
    expect(clock.seconds(31_000) - clock.seconds(30_000)).toBeCloseTo(2)
  })

  it('setting the same mode again is a no-op', () => {
    const clock = createOrbClock(1, true, 0)
    const at = clock.seconds(5000)
    clock.setReduced(true, 5000)
    expect(clock.seconds(5000)).toBeCloseTo(at)
    expect(clock.seconds(6000) - clock.seconds(5000)).toBeCloseTo(ORB_REDUCED_MOTION_SCALE)
  })
})

describe('deferred one-off paints: nothing paints behind a hidden overlay', () => {
  afterEach(() => setOverlayHidden(false))

  it('paints at once while shown', () => {
    const paint = vi.fn()
    const deferred = createDeferredPaint(paint, () => false)
    deferred.request()
    expect(paint).toHaveBeenCalledTimes(1)
    deferred.dispose()
  })

  it('while hidden, any number of requests paint nothing; showing the overlay paints exactly once', () => {
    const paint = vi.fn()
    const deferred = createDeferredPaint(paint, () => overlayHidden())
    setOverlayHidden(true)
    deferred.request()
    deferred.request()
    deferred.request()
    expect(paint).not.toHaveBeenCalled()
    setOverlayHidden(false)
    expect(paint).toHaveBeenCalledTimes(1)
    setOverlayHidden(true)
    setOverlayHidden(false)
    expect(paint).toHaveBeenCalledTimes(1)
    deferred.dispose()
  })

  it('flush paints a pending frame once the surface is visible; a disposed one never paints', () => {
    const paint = vi.fn()
    let hidden = true
    const deferred = createDeferredPaint(paint, () => hidden)
    deferred.request()
    deferred.flush()
    expect(paint).not.toHaveBeenCalled()
    hidden = false
    deferred.flush()
    deferred.flush()
    expect(paint).toHaveBeenCalledTimes(1)
    hidden = true
    deferred.request()
    deferred.dispose()
    hidden = false
    deferred.flush()
    setOverlayHidden(true)
    setOverlayHidden(false)
    expect(paint).toHaveBeenCalledTimes(1)
  })
})
