import { describe, expect, it } from 'vitest'
import { hoverRestTop, topClamp, type DisplayMetrics, type Rect } from './island/geometry'
import {
  ORB_PAD_PX,
  circleRestActive,
  circleRestAt,
  createUserAnchor,
  resizeTopY,
  resolveDragBounds
} from './island/orb-placement'
import { createOrbDrag } from './island/orb-drag'
import { overlayRestReportedHeight } from '@shared/overlay-orb'

/**
 * A dragged orb or Bar stays where the user put it. These drive the real placement functions that index.ts's
 * resizeTo, moveBy, setWindowMode and restoreBarWidth call (overlay-cursor-stability.test.ts runs those callers
 * themselves), so a regression in the arithmetic or the anchor bookkeeping fails here without reading source.
 */
const DISPLAY: DisplayMetrics = {
  bounds: { x: 0, y: 0, width: 1800, height: 1169 },
  workArea: { x: 0, y: 39, width: 1800, height: 1130 },
  hasNotch: true,
  notchWidth: 200,
  menuBarHeight: 39,
  source: 'helper'
}
const SIDE: Rect = { x: 1800, y: 0, width: 1440, height: 900 }

const ON_DISPLAY_1 = { getDisplayMatching: () => ({ id: 1 }) }

function windowAt(bounds: Rect, destroyed = false): { isDestroyed(): boolean; getBounds(): Rect } {
  return { isDestroyed: () => destroyed, getBounds: () => bounds }
}

function bar(anchorY: number | null, height: number, over: Partial<Parameters<typeof resizeTopY>[0]> = {}): number {
  return resizeTopY({
    layout: 'bar',
    islandResting: false,
    anchorY,
    height,
    metrics: DISPLAY,
    topMargin: 8,
    edgeMargin: 8,
    ...over
  })
}

describe('resizeTo and moveBy keep a dragged orb where the user put it', () => {
  it('the y a resize writes comes from the user anchor, not a bare topClamp', () => {
    const anchor = createUserAnchor(() => windowAt(DISPLAY.workArea), ON_DISPLAY_1)
    anchor.set(600)
    expect(bar(anchor.on(1), 120)).toBe(600)
    expect(bar(anchor.on(1), 120)).not.toBe(topClamp('bar', DISPLAY, 8))
  })

  it('an anchor set on another display is ignored once the window is on a different one', () => {
    const anchor = createUserAnchor(() => windowAt(DISPLAY.workArea), ON_DISPLAY_1)
    anchor.set(600)
    expect(anchor.on(2)).toBeNull()
    expect(bar(anchor.on(2), 120)).toBe(topClamp('bar', DISPLAY, 8))
  })

  it('clearing the anchor, or having no live window, leaves no anchor (a right-edge sidecar y is not one)', () => {
    const anchor = createUserAnchor(() => windowAt(DISPLAY.workArea), ON_DISPLAY_1)
    anchor.set(600)
    anchor.set(null)
    expect(anchor.on(1)).toBeNull()
    const gone = createUserAnchor(() => windowAt(DISPLAY.workArea, true), ON_DISPLAY_1)
    gone.set(600)
    expect(gone.on(1)).toBeNull()
    const none = createUserAnchor(() => null, ON_DISPLAY_1)
    none.set(600)
    expect(none.on(1)).toBeNull()
  })

  it('a swap that fails puts the saved anchor back, display included', () => {
    const anchor = createUserAnchor(() => windowAt(DISPLAY.workArea), ON_DISPLAY_1)
    anchor.set(600, 3)
    const saved = anchor.save()
    anchor.set(40, 1)
    anchor.restore(saved)
    expect(anchor.on(3)).toBe(600)
    expect(anchor.on(1)).toBeNull()
  })

  it('Hide/Island parking never takes the Bar anchor: rest sits at the physical top, revealed at the top clamp', () => {
    expect(bar(600, 51, { layout: 'hide', islandResting: true })).toBe(hoverRestTop(DISPLAY))
    expect(bar(600, 120, { layout: 'island' })).toBe(topClamp('island', DISPLAY, 8))
  })

  it('the circle rest ignores the renderer height report, and only at the circle width', () => {
    const rest = circleRestAt(true, 'bar', 'jakub', 51)
    expect(rest).toEqual({ width: 51, height: 51 })
    expect(overlayRestReportedHeight(55, rest)).toBe(51)
    expect(circleRestAt(true, 'bar', 'jakub', 400)).toBeNull() // a hugged toast or prompt keeps its own height
    expect(circleRestAt(false, 'bar', 'jakub', 51)).toBeNull()
    expect(circleRestAt(true, 'hide', 'jakub', 51)).toBeNull()
  })

  it('the Circle rest is active only for a minimized Bar in a circle style', () => {
    expect(circleRestActive(true, 'bar', 'jakub')).toBe(true)
    expect(circleRestActive(true, 'bar', 'obsidian')).toBe(true)
    expect(circleRestActive(true, 'bar', 'bar')).toBe(false)
    expect(circleRestActive(false, 'bar', 'jakub')).toBe(false)
    expect(circleRestActive(true, 'island', 'jakub')).toBe(false)
  })
})

describe('a drag keeps the circle whole on a display', () => {
  const screen = {
    getAllDisplays: () => [{ bounds: DISPLAY.bounds }, { bounds: SIDE }],
    getDisplayMatching: (r: Rect) => {
      const onSide = r.x >= 1800
      return { bounds: onSide ? SIDE : DISPLAY.bounds, workArea: onSide ? SIDE : DISPLAY.workArea }
    }
  }
  const drag = (from: Rect, dx: number, dy: number, circle: boolean, reachable = true): Rect =>
    resolveDragBounds({
      from,
      dx,
      dy,
      circle,
      edgeMargin: 40,
      isReachable: () => reachable,
      screen,
      refit: (r) => r
    })
  const orb: Rect = { x: 900, y: 500, width: 51, height: 51 }

  it('moves freely while the orb square stays on the union of display bounds', () => {
    expect(drag(orb, 30, 20, true)).toEqual({ ...orb, x: 930, y: 520 })
    // across the seam of two displays, in a small step
    const atSeam = drag({ ...orb, x: 1780 }, 15, 0, true)
    expect(atSeam.x).toBe(1795)
  })

  it('pulls a fling past every display back so the whole orb square is on one', () => {
    const next = drag(orb, -5000, 0, true)
    expect(next.x).toBe(-ORB_PAD_PX) // the 10px shadow pad (5 each side) may hang off, the orb itself may not
    const down = drag(orb, 0, 5000, true)
    expect(down.y).toBe(DISPLAY.bounds.y + DISPLAY.bounds.height - orb.height + ORB_PAD_PX)
  })

  it('a non-circle window keeps the edge-margin rule and the reachable check of its display', () => {
    const bar: Rect = { x: 460, y: 100, width: 880, height: 120 }
    expect(drag(bar, 10, 10, false, true)).toEqual({ ...bar, x: 470, y: 110 })
    const pulled = drag(bar, -5000, 0, false, false)
    expect(pulled.x).toBe(40 - bar.width) // only the 40px margin of the bar stays on screen
  })
})

describe('a renderer that dies or wedges mid-drag ends the drag; no timer runs during a live drag', () => {
  function rig(): {
    drag: ReturnType<typeof createOrbDrag>
    fire: (event: string) => void
    bounds: () => Rect
  } {
    let bounds: Rect = { x: 1000, y: 1450, width: 51, height: 51 } // orb straddles the strip below the work area
    const drag = createOrbDrag({
      window: () => ({
        isDestroyed: () => false,
        getBounds: () => ({ ...bounds }),
        setBounds: (b) => (bounds = { ...b })
      }),
      enabled: () => true,
      workAreas: () => [{ x: 0, y: 0, width: 2560, height: 1440 }],
      onSettled: () => {}
    })
    const listeners = new Map<string, () => void>()
    drag.endOnRendererLoss({ on: (event, fn) => void listeners.set(event, fn) })
    return { drag, fire: (event) => listeners.get(event)?.(), bounds: () => bounds }
  }

  it.each(['render-process-gone', 'unresponsive'])('%s settles the orb onto the work area', (event) => {
    const t = rig()
    t.drag.moved()
    t.fire(event)
    expect(t.bounds().y).toBeLessThan(1450)
  })

  it('a live drag settles on no timer, only on its end', () => {
    const t = rig()
    t.drag.moved()
    t.drag.resized() // a resize during a drag does not settle
    expect(t.bounds().y).toBe(1450)
    t.drag.end()
    expect(t.bounds().y).toBeLessThan(1450)
  })
})
