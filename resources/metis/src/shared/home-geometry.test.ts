import { describe, expect, it } from 'vitest'
import {
  clampHomeBounds,
  defaultHomeBounds,
  HOME_BOUNDS_MAX_DISPLAYS,
  HOME_DEFAULT_SIZE,
  HOME_MIN_SIZE,
  HOME_TOP_INSET_PX,
  homeDisplayFor,
  readHomeBoundsEntry,
  rehomeBounds,
  rememberHomeBounds,
  resolveHomeBounds,
  type HomeDisplay,
  type HomeRect
} from './home-geometry'
import { BAR_IDLE_HEIGHT_PX } from './overlay-chrome'

/** A built-in Retina (menu bar 37) and an external 4K to its left (negative x), as on a real desk. */
const BUILT_IN: HomeDisplay = { id: 1, workArea: { x: 0, y: 37, width: 1512, height: 945 } }
const EXTERNAL: HomeDisplay = { id: 69733632, workArea: { x: -2560, y: 25, width: 2560, height: 1415 } }

function inside(r: HomeRect, wa: HomeRect): boolean {
  return r.x >= wa.x && r.y >= wa.y && r.x + r.width <= wa.x + wa.width && r.y + r.height <= wa.y + wa.height
}

describe('Home geometry (G51, R054)', () => {
  it('opens at the top edge, centred, below the bar band (DESIGN.md D-04)', () => {
    const r = defaultHomeBounds(BUILT_IN.workArea)
    expect(HOME_TOP_INSET_PX).toBeGreaterThan(BAR_IDLE_HEIGHT_PX)
    expect(r.y).toBe(BUILT_IN.workArea.y + HOME_TOP_INSET_PX)
    expect(r.width).toBe(HOME_DEFAULT_SIZE.width)
    expect(r.x + r.width / 2).toBeCloseTo(BUILT_IN.workArea.x + BUILT_IN.workArea.width / 2, 0)
    expect(inside(r, BUILT_IN.workArea)).toBe(true)
  })

  it('on a small display the default still fits wholly inside the work area', () => {
    const small = { x: 0, y: 25, width: 1024, height: 600 }
    const r = defaultHomeBounds(small)
    expect(inside(r, small)).toBe(true)
    expect(r.width).toBeGreaterThanOrEqual(HOME_MIN_SIZE.width)
    expect(r.height).toBeGreaterThanOrEqual(HOME_MIN_SIZE.height)
  })

  it('a work area smaller than the minimum gets the whole work area, never an overflow', () => {
    const tiny = { x: 10, y: 20, width: 500, height: 300 }
    expect(clampHomeBounds({ x: -900, y: 4000, width: 2000, height: 2000 }, tiny)).toEqual(tiny)
  })

  it('remembers a place per display and restores it on that display only', () => {
    const moved = { x: -2000, y: 300, width: 1000, height: 700 }
    const saved = rememberHomeBounds(null, EXTERNAL, moved, 10)
    expect(Object.keys(saved)).toEqual([String(EXTERNAL.id)])
    expect(resolveHomeBounds(EXTERNAL, saved)).toEqual(moved)
    // The built-in display has no remembered place: it gets its default.
    expect(resolveHomeBounds(BUILT_IN, saved)).toEqual(defaultHomeBounds(BUILT_IN.workArea))
  })

  it('stores fractions of the work area, never a raw desktop coordinate', () => {
    const saved = rememberHomeBounds(null, EXTERNAL, { x: -2000, y: 300, width: 1000, height: 700 }, 10)
    const entry = saved[String(EXTERNAL.id)]
    for (const v of [entry.x, entry.y, entry.width, entry.height]) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  it('a remembered place survives a resolution change by scaling with the work area', () => {
    const saved = rememberHomeBounds(null, BUILT_IN, { x: 100, y: 137, width: 756, height: 472 }, 1)
    const scaled: HomeDisplay = { id: BUILT_IN.id, workArea: { x: 0, y: 37, width: 3024, height: 1890 } }
    const r = resolveHomeBounds(scaled, saved)
    expect(r.width).toBe(1512)
    expect(inside(r, scaled.workArea)).toBe(true)
  })

  it('ignores malformed or out-of-range saved entries instead of trusting them', () => {
    expect(readHomeBoundsEntry({ x: 2, y: 0, width: 0.5, height: 0.5, at: 1 })).toBeNull()
    expect(readHomeBoundsEntry({ x: 0, y: 0, width: 0, height: 0.5 })).toBeNull()
    expect(readHomeBoundsEntry('nope')).toBeNull()
    expect(readHomeBoundsEntry({ x: Number.NaN, y: 0, width: 1, height: 1 })).toBeNull()
    const saved = { [String(BUILT_IN.id)]: { x: -1, y: 0, width: 1, height: 1, at: 0 } }
    expect(resolveHomeBounds(BUILT_IN, saved)).toEqual(defaultHomeBounds(BUILT_IN.workArea))
  })

  it('keeps at most the most recently saved displays', () => {
    let saved: Record<string, unknown> = {}
    for (let i = 0; i < HOME_BOUNDS_MAX_DISPLAYS + 4; i++) {
      saved = rememberHomeBounds(
        saved,
        { id: 100 + i, workArea: BUILT_IN.workArea },
        defaultHomeBounds(BUILT_IN.workArea),
        i
      )
    }
    const keys = Object.keys(saved)
    expect(keys).toHaveLength(HOME_BOUNDS_MAX_DISPLAYS)
    expect(keys).not.toContain('100')
    expect(keys).toContain(String(100 + HOME_BOUNDS_MAX_DISPLAYS + 3))
  })

  it('a window belongs to the display it overlaps most, else the nearest one', () => {
    expect(homeDisplayFor({ x: -100, y: 100, width: 800, height: 600 }, [BUILT_IN, EXTERNAL])?.id).toBe(BUILT_IN.id)
    expect(homeDisplayFor({ x: -700, y: 100, width: 800, height: 600 }, [BUILT_IN, EXTERNAL])?.id).toBe(EXTERNAL.id)
    expect(homeDisplayFor({ x: 9000, y: 9000, width: 800, height: 600 }, [BUILT_IN, EXTERNAL])?.id).toBe(BUILT_IN.id)
    expect(homeDisplayFor({ x: 0, y: 0, width: 1, height: 1 }, [])).toBeNull()
  })

  it('unplugging the external display brings Home back whole onto the remaining one (T054)', () => {
    const onExternal = { x: -2000, y: 300, width: 1000, height: 700 }
    const saved = rememberHomeBounds(null, BUILT_IN, { x: 300, y: 200, width: 900, height: 600 }, 5)
    const next = rehomeBounds(onExternal, [BUILT_IN], saved)
    expect(next).toEqual({ x: 300, y: 200, width: 900, height: 600 })
    expect(next && inside(next, BUILT_IN.workArea)).toBe(true)
  })

  it('a window hanging off the edge after a work-area change is pulled back in, keeping its size', () => {
    const next = rehomeBounds({ x: 1000, y: 600, width: 800, height: 600 }, [BUILT_IN], null)
    expect(next).toEqual({ x: 712, y: 382, width: 800, height: 600 })
  })

  it('a window already wholly inside a work area is left where the person put it', () => {
    expect(rehomeBounds({ x: 100, y: 100, width: 800, height: 600 }, [BUILT_IN, EXTERNAL], null)).toBeNull()
  })
})
