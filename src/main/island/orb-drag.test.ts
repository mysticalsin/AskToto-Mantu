import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrbDrag } from './orb-drag'
import type { Rect } from './geometry'

// A laptop below an external: the 25px menu-bar strip (y 1440..1465) is on a display but outside its work area.
const WORK: Rect[] = [
  { x: 0, y: 0, width: 2560, height: 1440 },
  { x: 560, y: 1465, width: 1440, height: 875 }
]

function setup(start: Rect, enabled = true) {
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
    enabled: () => enabled,
    workAreas: () => WORK,
    pad: 5,
    onSettled: (b) => settled.push(b)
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

  it('a 5s hold mid-drag does not settle (no timer during a live drag)', () => {
    const t = setup(STRIP)
    t.drag.moved()
    vi.advanceTimersByTime(5000)
    expect(t.writes).toEqual([])
    expect(t.get().y).toBe(1450)
  })

  it.each([
    'render-process-gone',
    'unresponsive'
  ])('a renderer-health event (%s) ends the drag and settles', (event) => {
    const t = setup(STRIP)
    const listeners = new Map<string, () => void>()
    t.drag.endOnRendererLoss({ on: (name, fn) => void listeners.set(name, fn) })
    t.drag.moved()
    listeners.get(event)?.()
    expect(t.get().y).toBeGreaterThanOrEqual(1460)
    t.drag.resized() // dragActive is cleared: the next resize settles normally
  })

  it('an event from a retired window does not settle the current orb; one from the live window does', () => {
    const t = setup(STRIP)
    const listeners = new Map<string, () => void>()
    let live = false
    t.drag.endOnRendererLoss({ on: (name, fn) => void listeners.set(name, fn) }, () => live)
    t.drag.moved()
    listeners.get('render-process-gone')?.()
    listeners.get('unresponsive')?.()
    expect(t.writes).toEqual([])
    live = true
    listeners.get('unresponsive')?.()
    expect(t.get().y).toBeGreaterThanOrEqual(1460)
  })

  it('after a lost drag end, the next non-drag change clears the stuck active flag', () => {
    const t = setup(STRIP)
    t.drag.moved()
    t.drag.end()
    t.set({ ...STRIP })
    t.drag.resized()
    expect(t.get().y).toBeGreaterThanOrEqual(1460)
  })

  it('a non-circle style (disabled) never moves the window, on end or resize', () => {
    const t = setup(STRIP, false)
    t.drag.moved()
    t.drag.end()
    t.drag.resized()
    expect(t.writes).toEqual([])
    expect(t.get().y).toBe(1450)
  })

  it('reports isActive() during a live drag and notifies onMoved so reconciler anchors stay in sync', () => {
    let movedCalls = 0
    let bounds = { ...STRIP }
    const drag = createOrbDrag({
      window: () => ({
        isDestroyed: () => false,
        getBounds: () => ({ ...bounds }),
        setBounds: (b) => {
          bounds = { ...b }
        }
      }),
      enabled: () => true,
      workAreas: () => WORK,
      pad: 5,
      onMoved: () => {
        movedCalls += 1
      },
      onSettled: () => {}
    })
    expect(drag.isActive()).toBe(false)
    drag.moved()
    expect(drag.isActive()).toBe(true)
    expect(movedCalls).toBe(1)
    drag.end()
    expect(drag.isActive()).toBe(false)
  })
})
