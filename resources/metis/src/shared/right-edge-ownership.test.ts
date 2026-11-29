import { describe, expect, it } from 'vitest'
import {
  RIGHT_EDGE_DEFAULT_ANCHOR,
  RIGHT_EDGE_MARGIN_PX,
  anchorY,
  legacyDrawerRect,
  restRect
} from './right-edge-geometry'
import { assertDistinctScreenSaverLevels, exclusiveRightEdgeRect, rightEdgeOwnerHost } from './right-edge-ownership'
import { NATIVE_WINDOW_MATRIX, UI_SURFACE_HOST, windowPolicy } from './window-layering'

const WORK = { x: 0, y: 25, width: 1440, height: 800 }

describe('right-edge ownership (T1108-013)', () => {
  it('the coach window is the display edge and the sidecar stays on the overlay', () => {
    expect(UI_SURFACE_HOST['coach-edge']).toBe('coach')
    expect(UI_SURFACE_HOST['right-edge-sidecar']).toBe('overlay')
    expect(windowPolicy('coach').relativeLevel).not.toBe(windowPolicy('overlay').relativeLevel)
  })

  it('rejects a sidecar and a coach edge that claim different windows', () => {
    expect(() =>
      rightEdgeOwnerHost({
        'right-edge-sidecar': 'overlay',
        'coach-edge': 'coach'
      })
    ).toThrow(/dual right-edge ownership/)
  })

  it('accepts one host and rejects none', () => {
    expect(rightEdgeOwnerHost({ 'right-edge-sidecar': 'overlay', 'coach-edge': 'overlay' })).toBe('overlay')
    expect(() => rightEdgeOwnerHost({})).toThrow(/dual right-edge ownership/)
  })

  it('keeps the open drawer inset by the edge margin and on the stored anchor', () => {
    const stored = 0.55
    const open = exclusiveRightEdgeRect(WORK, true, stored)
    const drawer = legacyDrawerRect(WORK, anchorY(WORK, stored))
    const stripped = { ...drawer, x: WORK.x + WORK.width - drawer.width }
    expect(open).toEqual(drawer)
    expect(open).not.toEqual(stripped)
    expect(open.x + open.width).toBe(WORK.x + WORK.width - RIGHT_EDGE_MARGIN_PX)

    const def = exclusiveRightEdgeRect(WORK, true)
    expect(def.y).toBe(legacyDrawerRect(WORK, anchorY(WORK, RIGHT_EDGE_DEFAULT_ANCHOR)).y)
    expect(def.y).not.toBe(legacyDrawerRect(WORK, anchorY(WORK, 0.2)).y)
    expect(open.y).not.toBe(def.y)
  })

  it('the shut handle follows the same anchor and stays flush for the hover', () => {
    const shut = exclusiveRightEdgeRect(WORK, false, 0.4)
    expect(shut).toEqual(restRect('handle', WORK, anchorY(WORK, 0.4)))
    expect(shut.x + shut.width).toBe(WORK.x + WORK.width)
  })

  it('a bad anchor falls back to the shared default instead of throwing', () => {
    expect(exclusiveRightEdgeRect(WORK, true, Number.NaN)).toEqual(exclusiveRightEdgeRect(WORK, true))
    expect(exclusiveRightEdgeRect(WORK, false, Number.POSITIVE_INFINITY).x).toBe(
      exclusiveRightEdgeRect(WORK, false).x
    )
  })
})

describe('screen-saver z-order (T1131-024)', () => {
  it('every screen-saver window has its own relativeLevel', () => {
    assertDistinctScreenSaverLevels(NATIVE_WINDOW_MATRIX)
    const savers = NATIVE_WINDOW_MATRIX.filter((row) => row.alwaysOnTop === 'screen-saver')
    expect(savers.map((row) => [row.id, row.relativeLevel])).toEqual([
      ['overlay', 0],
      ['annotation', 1],
      ['connector-confirm', 3],
      ['coach', 2],
      ['dictation-hud', 4]
    ])
    expect(windowPolicy('overlay').relativeLevel).toBeLessThan(windowPolicy('annotation').relativeLevel ?? 0)
    expect(windowPolicy('annotation').relativeLevel).toBeLessThan(windowPolicy('coach').relativeLevel ?? 0)
    expect(windowPolicy('coach').relativeLevel).toBeLessThan(windowPolicy('connector-confirm').relativeLevel ?? 0)
    const confirmLevel = windowPolicy('connector-confirm').relativeLevel ?? 0
    const hudLevel = windowPolicy('dictation-hud').relativeLevel ?? 0
    expect(confirmLevel).toBeLessThan(hudLevel)
    expect(windowPolicy('permission-helper').alwaysOnTop).toBe('floating')
    expect(windowPolicy('permission-helper').relativeLevel).toBe(0)
  })

  it('a second screen-saver window cannot reuse the overlay level', () => {
    expect(() =>
      assertDistinctScreenSaverLevels([
        { id: 'overlay', alwaysOnTop: 'screen-saver', relativeLevel: 0 },
        { id: 'coach', alwaysOnTop: 'screen-saver', relativeLevel: 0 }
      ])
    ).toThrow(/relativeLevel collision/)
    expect(() =>
      assertDistinctScreenSaverLevels([{ id: 'coach', alwaysOnTop: 'screen-saver', relativeLevel: null }])
    ).toThrow(/without a relativeLevel/)
  })

  it('ignores a floating window and an empty stack', () => {
    expect(() =>
      assertDistinctScreenSaverLevels([
        { id: 'permission-helper', alwaysOnTop: 'floating', relativeLevel: 0 },
        { id: 'overlay', alwaysOnTop: 'screen-saver', relativeLevel: 0 }
      ])
    ).not.toThrow()
    expect(() => assertDistinctScreenSaverLevels([])).not.toThrow()
  })
})
