import { describe, expect, it, vi } from 'vitest'
import { prefFromDisplay, type DisplayPref } from '@shared/display-target'
import { coachEdgeRect } from '@shared/coach-edge'
import { hudPlacement, HUD_WINDOW_SIZE } from './features/dictation-capture/hud-geometry'
import { overlayPlacementPosition, type DisplayMetrics } from './island/geometry'
import { createDisplayTarget, followPinnedDisplay } from './display-target'
import { BUILT_IN, FOLD, TOP, FakeScreen, fakeWindow, type FakeDisplay } from './display-target-fake-screen.test'

function setup(initial: DisplayPref | null = null) {
  const screen = new FakeScreen()
  let pref = initial
  const writes: DisplayPref[] = []
  const target = createDisplayTarget<FakeDisplay>({
    screen,
    readPref: () => pref,
    writePref: (p) => void writes.push((pref = p))
  })
  target.start()
  return { screen, target, writes, setPref: (p: DisplayPref | null) => void (pref = p) }
}

const metrics = (d: FakeDisplay): DisplayMetrics => ({
  bounds: d.bounds,
  workArea: d.workArea,
  hasNotch: false,
  notchWidth: 0,
  menuBarHeight: d.bounds.height - d.workArea.height,
  source: 'heuristic'
})
const within = (r: { x: number; y: number; width: number; height: number }, d: FakeDisplay): boolean =>
  r.x >= d.workArea.x &&
  r.y >= d.workArea.y &&
  r.x + r.width <= d.workArea.x + d.workArea.width &&
  r.y + r.height <= d.workArea.y + d.workArea.height

describe('pointer mode (default)', () => {
  it('opens on the display under the pointer, on the top monitor with negative coordinates', () => {
    const { screen, target } = setup()
    screen.pointer = { x: 400, y: -500 }
    expect(target.current()).toBe(TOP)
    // in the menu bar strip, which is outside the work area: still that display, not the primary
    screen.pointer = { x: 400, y: -1075 }
    expect(target.current()).toBe(TOP)
    screen.pointer = { x: 2000, y: 300 }
    expect(target.current()).toBe(FOLD)
  })
  it('pins nothing: existing windows stay where they are', () => {
    const { target } = setup()
    expect(target.pinned()).toBeNull()
    expect(target.displayFor({ x: 10, y: 10, width: 100, height: 100 })).toBe(BUILT_IN)
    const win = fakeWindow({ x: 10, y: 10, width: 880, height: 120 })
    expect(followPinnedDisplay(win, target)).toBe(BUILT_IN)
    expect(win.calls).toHaveLength(0)
  })
})

describe('a chosen display', () => {
  it('lists all three displays and marks the active one', () => {
    const { target } = setup(prefFromDisplay(FOLD))
    const choices = target.choices()
    expect(choices.options.map((o) => o.name)).toEqual(['LEN S24e-03', 'Built-in Retina Display', 'Fold'])
    expect(choices.activeId).toBe(FOLD.id)
    expect(choices.fallback).toBe(false)
  })

  it('puts every surface on Fold: bar top centre, coach on its right edge, HUD bottom centre', () => {
    const { screen, target } = setup(prefFromDisplay(FOLD))
    screen.pointer = { x: 100, y: -300 } // the pointer is on the top monitor; the choice wins
    const fold = target.current()
    expect(fold).toBe(FOLD)
    const bar = { width: 880, height: 120 }
    const pos = overlayPlacementPosition({ placement: 'top-center', ...bar, layout: 'bar', metrics: metrics(fold), topMargin: 8 })
    expect(pos.x + bar.width / 2).toBe(FOLD.workArea.x + FOLD.workArea.width / 2)
    expect(pos.y).toBe(FOLD.workArea.y + 8)
    expect(within({ ...pos, ...bar }, FOLD)).toBe(true)

    const coach = coachEdgeRect(fold.workArea, false)
    expect(coach.x + coach.width).toBe(FOLD.workArea.x + FOLD.workArea.width)
    expect(coach.y).toBeGreaterThanOrEqual(FOLD.workArea.y)
    expect(coach.y + coach.height).toBeLessThanOrEqual(FOLD.workArea.y + FOLD.workArea.height)

    const hud = hudPlacement([fold.workArea], { x: fold.workArea.x, y: fold.workArea.y })
    expect(hud.x + hud.width / 2).toBe(FOLD.workArea.x + FOLD.workArea.width / 2)
    expect(hud.y + hud.height).toBe(FOLD.workArea.y + FOLD.workArea.height - 28)
    expect(hud.width).toBe(HUD_WINDOW_SIZE.width)
  })

  it('works on the display above, whose coordinates are negative', () => {
    const { target } = setup(prefFromDisplay(TOP))
    const top = target.current()
    const bar = { width: 880, height: 120 }
    const pos = overlayPlacementPosition({ placement: 'top-center', ...bar, layout: 'bar', metrics: metrics(top), topMargin: 8 })
    expect(pos).toEqual({ x: -70 + (1920 - 880) / 2, y: -1080 + 25 + 8 })
    expect(pos.y).toBeLessThan(0)
    const hud = hudPlacement([top.workArea], { x: top.workArea.x, y: top.workArea.y })
    expect(hud.y).toBeLessThan(0)
    expect(within(hud, TOP)).toBe(true)
  })

  it('moves a window on another display to the chosen one, and applies it twice on Windows (scale 2 to 1)', () => {
    const { target } = setup(prefFromDisplay(FOLD))
    const win = fakeWindow({ x: 460, y: 38, width: 880, height: 120 }) // on the built-in (scale 2)
    expect(followPinnedDisplay(win, target, 'win32')).toBe(FOLD)
    expect(win.getBounds()).toEqual({ x: 1850 + (1920 - 880) / 2, y: 25, width: 880, height: 120 })
    expect(win.calls).toHaveLength(2)
    const mac = fakeWindow({ x: 460, y: 38, width: 880, height: 120 })
    followPinnedDisplay(mac, target, 'darwin')
    expect(mac.calls).toHaveLength(1)
    // already there: untouched
    const same = fakeWindow({ x: 2400, y: 25, width: 880, height: 120 })
    followPinnedDisplay(same, target, 'win32')
    expect(same.calls).toHaveLength(0)
  })

  it('falls back to the pointer display when it is unplugged, and moves back when it returns', () => {
    const { screen, target } = setup(prefFromDisplay(FOLD))
    const changed = vi.fn()
    target.onChange(changed)
    screen.pointer = { x: 100, y: 100 }
    screen.remove(FOLD)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(target.current()).toBe(BUILT_IN)
    expect(target.choices().fallback).toBe(true)
    expect(target.pinned()).toBe(BUILT_IN)
    screen.add(FOLD)
    expect(changed).toHaveBeenCalledTimes(2)
    expect(target.current()).toBe(FOLD)
    expect(target.choices().fallback).toBe(false)
  })

  it('stays quiet on display events that do not change the target', () => {
    const { screen, target } = setup(prefFromDisplay(FOLD))
    const changed = vi.fn()
    target.onChange(changed)
    screen.emit('display-metrics-changed')
    screen.remove(TOP)
    expect(changed).not.toHaveBeenCalled()
  })

  it('notifies when the setting changes and on refresh only', () => {
    const { target, setPref } = setup(null)
    const changed = vi.fn()
    target.onChange(changed)
    target.refresh()
    expect(changed).not.toHaveBeenCalled()
    setPref(prefFromDisplay(TOP))
    target.refresh()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(target.pinned()).toBe(TOP)
    setPref(null)
    target.refresh()
    expect(changed).toHaveBeenCalledTimes(2)
    expect(target.pinned()).toBeNull()
  })

  it('re-saves the choice under the new id when the same monitor returns with another id', () => {
    const { screen, target, writes } = setup(prefFromDisplay(FOLD))
    screen.remove(FOLD)
    screen.add({ ...FOLD, id: 41 })
    expect(target.current().id).toBe(41)
    expect(writes.at(-1)?.id).toBe(41)
  })

  it('treats an unreadable setting as pointer mode', () => {
    const screen = new FakeScreen()
    const target = createDisplayTarget<FakeDisplay>({
      screen,
      readPref: () => {
        throw new Error('locked profile')
      }
    })
    expect(target.pinned()).toBeNull()
    expect(target.current()).toBe(BUILT_IN)
  })
})

describe('the HUD regression: a pointer in the menu bar', () => {
  it('is not sent to the first display', () => {
    const { screen, target } = setup()
    screen.pointer = { x: 500, y: -1078 } // top monitor menu bar row, outside its work area
    const area = target.current().workArea
    const hud = hudPlacement([area], { x: area.x, y: area.y })
    expect(within(hud, TOP)).toBe(true)
  })
})
