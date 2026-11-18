import { describe, expect, it } from 'vitest'
import { createMoveSizeLatch, MOVE_SIZE_LATCH_IDLE_MS, overlayMouseIgnore } from './overlay-pointer'

// Owner report 2026-11-18 (Windows, 125 %): pressing in the empty air around the bar grabbed the window, and the window
// grew while it was dragged (measured 880x192 -> 940x248 after 60 drag steps through moveBy).
describe('createMoveSizeLatch', () => {
  it('keeps the first step size for the whole gesture even when the live size drifts each step', () => {
    let t = 0
    const latch = createMoveSizeLatch(() => t)
    let live = { x: 100, y: 10, width: 880, height: 192 }
    const moved: Array<typeof live> = []
    for (let step = 0; step < 60; step++) {
      t += 16
      const from = latch.hold(live)
      moved.push(from)
      // what a fractional-scale round trip does: the written rect reads back one DIP larger
      live = { x: from.x + 3, y: from.y + 1, width: from.width + 1, height: from.height + 1 }
    }
    expect(moved.every((b) => b.width === 880 && b.height === 192)).toBe(true)
    expect(moved.at(-1)).toMatchObject({ x: 100 + 59 * 3, y: 10 + 59 })
  })

  it('takes the live size again after a pause or an explicit release', () => {
    let t = 0
    const latch = createMoveSizeLatch(() => t)
    expect(latch.hold({ width: 880, height: 192 })).toEqual({ width: 880, height: 192 })
    t += MOVE_SIZE_LATCH_IDLE_MS + 1
    expect(latch.hold({ width: 600, height: 120 })).toEqual({ width: 600, height: 120 })
    t += 10
    latch.release()
    expect(latch.hold({ width: 880, height: 400 })).toEqual({ width: 880, height: 400 })
  })
})

describe('overlayMouseIgnore', () => {
  const base = { platform: 'win32' as NodeJS.Platform, hideClickThrough: false, pointerOverAir: false, onboardingLive: false }

  it('Windows: the pointer over transparent air passes clicks through and keeps forwarding moves', () => {
    expect(overlayMouseIgnore({ ...base, pointerOverAir: true })).toEqual({ ignore: true, forward: true })
  })

  it('Windows: over the widget the window takes the mouse', () => {
    expect(overlayMouseIgnore(base)).toEqual({ ignore: false, forward: false })
  })

  it('the parked Hide rest keeps its whole-window click-through', () => {
    expect(overlayMouseIgnore({ ...base, hideClickThrough: true })).toEqual({ ignore: true, forward: false })
    expect(overlayMouseIgnore({ ...base, platform: 'darwin', hideClickThrough: true })).toEqual({ ignore: true, forward: false })
  })

  it('never passes clicks through the full-screen tour, and macOS is unchanged', () => {
    expect(overlayMouseIgnore({ ...base, pointerOverAir: true, onboardingLive: true })).toEqual({ ignore: false, forward: false })
    expect(overlayMouseIgnore({ ...base, platform: 'darwin', pointerOverAir: true })).toEqual({ ignore: false, forward: false })
  })
})
