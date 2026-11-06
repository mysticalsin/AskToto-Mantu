import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrbDrag } from './orb-drag'
import type { Rect } from './geometry'

// A laptop below an external: the 25px menu-bar strip (y 1440..1465) is on a display but outside its work area.
const WORK: Rect[] = [
  { x: 0, y: 0, width: 2560, height: 1440 },
  { x: 560, y: 1465, width: 1440, height: 875 }
]

function setup(start: Rect) {
  let bounds = { ...start }
  const settled: Rect[] = []
  const writes: Rect[] = []
  const drag = createOrbDrag({
    window: () => ({
      isDestroyed: () => false,
      getBounds: () => ({ ...bounds }),
      setBounds: (b) => {
        bounds = { ...b }
        writes.push({ ...b })
      }
    }),
    isMinimized: () => true,
    workAreas: () => WORK,
    pad: 5,
    onSettled: (b) => settled.push(b),
    fallbackMs: 2000
  })
  return {
    drag,
    settled,
    writes,
    get: () => bounds,
    set: (b: Rect) => {
      bounds = b
    }
  }
}
const STRIP: Rect = { x: 1000, y: 1450, width: 51, height: 51 } // orb sits in the menu-bar strip

describe('orb drag settle follows the drag-end signal, not a timer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a pause over the strip longer than 300ms does not clamp', () => {
    const t = setup(STRIP)
    t.drag.moved()
    vi.advanceTimersByTime(900)
    expect(t.writes).toEqual([])
    expect(t.get().y).toBe(1450)
  })

  it('the drag end settles immediately, with no timer wait', () => {
    const t = setup(STRIP)
    t.drag.moved()
    t.drag.end()
    expect(t.get().y).toBeGreaterThanOrEqual(1465 - 5)
    expect(t.settled).toHaveLength(1)
  })

  it('a resize during an active drag does not settle; after the end it does', () => {
    const t = setup(STRIP)
    t.drag.moved()
    t.drag.resized()
    expect(t.writes).toEqual([])
    t.drag.end()
    t.drag.resized()
    expect(t.writes).toHaveLength(1) // settled once at the end; the later resize is already inside
  })

  it('a resize with no drag settles (the orb is clamped onto a work area)', () => {
    const t = setup(STRIP)
    t.drag.resized()
    expect(t.get().y).toBeGreaterThanOrEqual(1460)
  })

  it('the fallback settles after a renderer that went silent mid-drag', () => {
    const t = setup(STRIP)
    t.drag.moved()
    vi.advanceTimersByTime(1900)
    expect(t.writes).toEqual([])
    vi.advanceTimersByTime(200)
    expect(t.get().y).toBeGreaterThanOrEqual(1460)
  })

  it('every move re-arms the fallback, so a live drag never hits it', () => {
    const t = setup(STRIP)
    for (let i = 0; i < 5; i++) {
      t.drag.moved()
      vi.advanceTimersByTime(1500)
    }
    expect(t.writes).toEqual([])
  })
})
