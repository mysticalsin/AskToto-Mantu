import { describe, expect, it, vi } from 'vitest'
import { orbFrameBudget } from './decorative-frame-loop'
import {
  ORB_REDUCED_MOTION_SCALE,
  orbClockSeconds,
  orbLoopRuns,
  orbMotionScale,
  prefersReducedMotion,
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
