/**
 * F11: "sometimes when the screen loads, it cuts the thing in two". A window must never straddle two displays, and
 * its first show must come after its final bounds. Uses the owner's three displays (built-in at the origin, a monitor
 * above at x=-70, "Fold" to the right with a 50px gap).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clampToDisplay, clampToDisplays, type DisplayRect } from '@shared/display-target'
import { createDisplayTarget } from './display-target'
import { scheduleFirstShow, type FirstShowWindow } from './lifecycle/first-show'
import { BUILT_IN, FOLD, TOP, FakeScreen, fakeWindow, type FakeDisplay } from './display-target-fake-screen.test'

const within = (r: DisplayRect, area: DisplayRect): boolean =>
  r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height
const intersects = (a: DisplayRect, b: DisplayRect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
/** True when the rect lies wholly on one display and touches no other. */
const onOneDisplay = (r: DisplayRect, displays: readonly FakeDisplay[], area: 'bounds' | 'workArea'): boolean =>
  displays.filter((d) => intersects(r, d.bounds)).length === 1 && displays.some((d) => within(r, d[area]))

const ALL = [BUILT_IN, TOP, FOLD]

describe('clampToDisplay', () => {
  it('leaves a rect that already fits the work area untouched', () => {
    const r = { x: 100, y: 100, width: 300, height: 200 }
    expect(clampToDisplay(r, BUILT_IN)).toEqual(r)
  })

  it('pulls a rect hanging over the right edge back inside the work area', () => {
    const out = clampToDisplay({ x: 1700, y: 100, width: 300, height: 200 }, BUILT_IN)
    expect(out).toEqual({ x: 1500, y: 100, width: 300, height: 200 })
  })

  it('works for a display with a negative origin', () => {
    const out = clampToDisplay({ x: -200, y: -1200, width: 400, height: 300 }, TOP)
    expect(within(out, TOP.workArea)).toBe(true)
    expect(out.x).toBe(-70)
    expect(out.y).toBe(TOP.workArea.y)
  })

  it('shrinks a rect larger than the work area to the work area', () => {
    const out = clampToDisplay({ x: 0, y: 0, width: 5000, height: 4000 }, FOLD)
    expect(out).toEqual(FOLD.workArea)
  })

  it('can clamp to the display bounds for the bar that sits in the menu-bar band', () => {
    const r = { x: 700, y: 0, width: 400, height: 60 }
    expect(clampToDisplay(r, BUILT_IN, 'bounds')).toEqual(r)
    expect(clampToDisplay(r, BUILT_IN).y).toBe(BUILT_IN.workArea.y)
  })
})

describe('clampToDisplays', () => {
  it('picks the display holding the centre of a rect that straddles two displays', () => {
    // 300 wide from x=1700: centre 1850 is Fold's first column, so it lands on Fold whatever the fallback.
    const onFold = clampToDisplays({ x: 1700, y: 100, width: 300, height: 200 }, ALL, BUILT_IN)
    expect(within(onFold, FOLD.workArea)).toBe(true)
    // Centre 1750 is Built-in's, though the rect reaches into the gap: it stays on Built-in.
    const onBuiltIn = clampToDisplays({ x: 1600, y: 100, width: 300, height: 200 }, ALL, FOLD)
    expect(within(onBuiltIn, BUILT_IN.workArea)).toBe(true)
  })

  it('uses the target display when no display holds the centre (the gap, or off every display)', () => {
    const gap = clampToDisplays({ x: 1670, y: 100, width: 300, height: 200 }, ALL, FOLD)
    expect(within(gap, FOLD.workArea)).toBe(true)
    const off = clampToDisplays({ x: 9000, y: 9000, width: 100, height: 100 }, ALL, TOP)
    expect(within(off, TOP.workArea)).toBe(true)
  })

  it('never returns a rect that touches two displays, wherever a 400x300 window starts', () => {
    for (let x = -600; x <= 3800; x += 97) {
      for (let y = -1300; y <= 1300; y += 89) {
        const out = clampToDisplays({ x, y, width: 400, height: 300 }, ALL, BUILT_IN)
        expect(onOneDisplay(out, ALL, 'workArea'), `start ${x},${y} -> ${JSON.stringify(out)}`).toBe(true)
      }
    }
  })
})

describe('the owner layout: pointer on each display, then unplugging one', () => {
  // The bug: bounds computed for one display (its work area, its scale) land on another, so the window straddles.
  const staleBounds = (from: FakeDisplay): DisplayRect => ({
    x: from.workArea.x + from.workArea.width - 150,
    y: from.workArea.y + 10,
    width: 400,
    height: 120
  })

  for (const [name, pointerDisplay] of [
    ['built-in', BUILT_IN],
    ['the monitor above', TOP],
    ['Fold', FOLD]
  ] as const) {
    it(`keeps a window on one display when the pointer is on ${name}`, () => {
      const screen = new FakeScreen()
      screen.pointer = { x: pointerDisplay.bounds.x + 20, y: pointerDisplay.bounds.y + 20 }
      const target = createDisplayTarget<FakeDisplay>({ screen, readPref: () => null })
      for (const source of ALL) {
        const out = clampToDisplays(staleBounds(source), screen.getAllDisplays(), target.current())
        expect(onOneDisplay(out, ALL, 'workArea'), `${source.label} bounds, pointer ${name}`).toBe(true)
      }
    })
  }

  it('moves a window that lived on Fold onto a remaining display when Fold is unplugged', () => {
    const screen = new FakeScreen()
    const win = fakeWindow({ x: 3300, y: 100, width: 400, height: 120 })
    screen.remove(FOLD)
    const remaining = screen.getAllDisplays()
    const out = clampToDisplays(win.getBounds(), remaining, screen.getDisplayMatching(win.getBounds()))
    expect(onOneDisplay(out, remaining, 'workArea')).toBe(true)
    expect(intersects(out, FOLD.bounds)).toBe(false)
  })

  it('moves a window that lived on the top monitor when it is unplugged', () => {
    const screen = new FakeScreen()
    screen.remove(TOP)
    const remaining = screen.getAllDisplays()
    const out = clampToDisplays({ x: 200, y: -900, width: 400, height: 120 }, remaining, screen.getPrimaryDisplay())
    expect(onOneDisplay(out, remaining, 'workArea')).toBe(true)
  })
})

describe('scheduleFirstShow: show only after the bounds are final', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const windowWith = (order: string[]) => {
    const listeners = new Map<string, () => void>()
    const win: FirstShowWindow = {
      isDestroyed: () => false,
      once: (event, listener) => void listeners.set(event, listener),
      removeListener: (event) => void listeners.delete(event)
    }
    return { win, fire: (event: string) => listeners.get(event)?.(), order }
  }

  it('does not show in the constructing task or on the next one, before ready-to-show', async () => {
    const order: string[] = []
    const { win } = windowWith(order)
    scheduleFirstShow(win, () => order.push('show'), { settleBounds: () => order.push('bounds') })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(order).toEqual([])
  })

  it('settles the bounds, then shows, on ready-to-show', () => {
    const order: string[] = []
    const { win, fire } = windowWith(order)
    scheduleFirstShow(win, () => order.push('show'), { settleBounds: () => order.push('bounds') })
    fire('ready-to-show')
    expect(order).toEqual(['bounds', 'show'])
  })

  it('falls back to a timeout that also settles the bounds first, and shows once', async () => {
    const order: string[] = []
    const { win, fire } = windowWith(order)
    scheduleFirstShow(win, () => order.push('show'), { settleBounds: () => order.push('bounds'), fallbackMs: 200 })
    await vi.advanceTimersByTimeAsync(199)
    expect(order).toEqual([])
    await vi.advanceTimersByTimeAsync(2)
    expect(order).toEqual(['bounds', 'show'])
    fire('ready-to-show')
    await vi.advanceTimersByTimeAsync(1000)
    expect(order).toEqual(['bounds', 'show'])
  })

  it('shows a window on one display even when its constructed bounds straddled two', () => {
    const order: string[] = []
    const { win, fire } = windowWith(order)
    const bounded = fakeWindow({ x: 1700, y: 100, width: 300, height: 200 })
    scheduleFirstShow(win, () => order.push(`show@${JSON.stringify(bounded.getBounds())}`), {
      settleBounds: () => bounded.setBounds(clampToDisplays(bounded.getBounds(), ALL, BUILT_IN))
    })
    fire('ready-to-show')
    expect(order).toHaveLength(1)
    expect(onOneDisplay(bounded.getBounds(), ALL, 'workArea')).toBe(true)
  })
})
