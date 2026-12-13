import { describe, expect, it } from 'vitest'
import { recenterXForWidth, topClamp, type DisplayMetrics, type Rect } from './geometry'
import { isOrbFullyVisible, resizeTopY } from './orb-placement'
import { circleRestWindowPx, overlayRestReportedHeight } from '@shared/overlay-orb'

const DISPLAY: DisplayMetrics = {
  bounds: { x: 0, y: 0, width: 1800, height: 1169 },
  workArea: { x: 0, y: 39, width: 1800, height: 1130 },
  hasNotch: true,
  notchWidth: 200,
  menuBarHeight: 39,
  source: 'helper'
}
const EDGE = 8
const TOP = 8

const input = (over: Partial<Parameters<typeof resizeTopY>[0]> = {}): Parameters<typeof resizeTopY>[0] => ({
  layout: 'bar',
  islandResting: false,
  anchorY: null,
  height: 51,
  metrics: DISPLAY,
  topMargin: TOP,
  edgeMargin: EDGE,
  ...over
})

describe('resizeTo keeps the user anchor (orb/bar teleported to the top after a drag)', () => {
  it('a dragged Bar keeps its y across circle collapse and bar expand (setMinimizedWidth at y=600)', () => {
    const circle = circleRestWindowPx()
    // collapse to the circle, then expand to the bar, then a streaming answer grows it: y never moves.
    for (const height of [circle, 120, 400, circle]) {
      expect(resizeTopY(input({ anchorY: 600, height }))).toBe(600)
    }
  })

  it('without an anchor the Bar falls back to the top clamp', () => {
    expect(resizeTopY(input())).toBe(topClamp('bar', DISPLAY, TOP))
  })

  it('a growing bar slides up against its anchor and returns when it shrinks', () => {
    const tall = resizeTopY(input({ anchorY: 900, height: 600 }))
    expect(tall).toBe(DISPLAY.workArea.y + DISPLAY.workArea.height - 600 - EDGE)
    expect(resizeTopY(input({ anchorY: 900, height: 120 }))).toBe(900)
  })

  it('an anchor above the work area is pulled back inside with the edge margin', () => {
    expect(resizeTopY(input({ anchorY: -50, height: 120 }))).toBe(DISPLAY.workArea.y + EDGE)
  })

  it('Hide and Island ignore the anchor: Hide rests at hoverRestTop, Island rests visibly at islandSafeTop + 4', () => {
    expect(resizeTopY(input({ layout: 'hide', islandResting: true, anchorY: 600 }))).toBe(DISPLAY.bounds.y)
    expect(resizeTopY(input({ layout: 'hide', anchorY: 600 }))).toBe(topClamp('hide', DISPLAY, TOP))
    expect(resizeTopY(input({ layout: 'island', islandResting: true, anchorY: 600 }))).toBe(
      topClamp('island', DISPLAY, TOP) + 4
    )
    expect(resizeTopY(input({ layout: 'island', anchorY: 600 }))).toBe(topClamp('island', DISPLAY, TOP))
  })

  it('a resting Bar park (islandResting) still rests at the physical top', () => {
    expect(resizeTopY(input({ islandResting: true, anchorY: 600 }))).toBe(DISPLAY.bounds.y)
  })
})

describe('circle rest is a stable square (no second setBounds to ~55 tall)', () => {
  it('ignores the renderer height report while minimized to the circle', () => {
    const rest = { width: circleRestWindowPx(), height: circleRestWindowPx() }
    expect(overlayRestReportedHeight(55, rest)).toBe(rest.height)
    expect(overlayRestReportedHeight(41 + 12 + 2, rest)).toBe(51)
  })

  it('passes the report through everywhere else', () => {
    expect(overlayRestReportedHeight(120, null)).toBe(120)
  })
})

describe('the circle can never be dragged partly off-screen', () => {
  const WORK: Rect[] = [DISPLAY.workArea]
  const SIDE: Rect[] = [DISPLAY.workArea, { x: 1800, y: 39, width: 1440, height: 1130 }]
  const size = circleRestWindowPx()
  const pad = 5

  it('the 41 orb square inside the 51 window must be fully on a display', () => {
    expect(isOrbFullyVisible(100, 100, size, size, WORK, pad)).toBe(true)
    // 5px of window (the shadow pad) may hang off; 6px clips the orb.
    expect(isOrbFullyVisible(-pad, 100, size, size, WORK, pad)).toBe(true)
    expect(isOrbFullyVisible(-pad - 1, 100, size, size, WORK, pad)).toBe(false)
    expect(isOrbFullyVisible(100, DISPLAY.workArea.y - pad - 1, size, size, WORK, pad)).toBe(false)
    expect(isOrbFullyVisible(1800 - size + pad + 1, 100, size, size, WORK, pad)).toBe(false)
  })

  it('a drag across the seam of two adjacent displays stays allowed', () => {
    expect(isOrbFullyVisible(1800 - 25, 300, size, size, SIDE, pad)).toBe(true)
  })

  it('a position over the gap above a shorter display is rejected', () => {
    expect(isOrbFullyVisible(1800 - 25, 0, size, size, SIDE, pad)).toBe(false)
  })
})

describe('expand/collapse never walks the orb sideways (+1px per cycle)', () => {
  const circle = circleRestWindowPx()
  const BAR = 880
  const cycle = (circleX: number): { circleX: number; barX: number } => {
    const barX = recenterXForWidth(circleX, circle, BAR, DISPLAY.workArea, EDGE)
    return { barX, circleX: recenterXForWidth(barX, BAR, circle, DISPLAY.workArea, EDGE) }
  }

  it('20 expand/collapse cycles from x=875 leave the circle at 875 and the bar centred over it', () => {
    let x = 875
    for (let i = 0; i < 20; i++) {
      const next = cycle(x)
      expect(Math.abs(next.barX + BAR / 2 - (x + circle / 2))).toBeLessThanOrEqual(1)
      x = next.circleX
    }
    expect(x).toBe(875)
  })

  it('collapse(expand(x)) === x and expand(collapse(x)) === x for odd and even x', () => {
    for (const x of [500, 501, 874, 875, 876, 900]) {
      expect(cycle(x).circleX).toBe(x)
      const collapsed = recenterXForWidth(x, BAR, circle, DISPLAY.workArea, EDGE)
      expect(recenterXForWidth(collapsed, circle, BAR, DISPLAY.workArea, EDGE)).toBe(x)
    }
  })
})
