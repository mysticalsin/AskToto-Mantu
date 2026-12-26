/**
 * F11: the overlay's display-change path (followDisplayTarget) puts a window that straddles two displays, or hangs
 * off an unplugged one, wholly on one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DisplayRect } from '@shared/display-target'
import { BUILT_IN, FOLD, TOP, FakeScreen, fakeWindow } from './display-target-fake-screen.test'

let fakeScreen: FakeScreen
vi.mock('electron', () => ({
  get screen() {
    return fakeScreen
  }
}))
vi.mock('./store', () => ({ getSettings: () => ({}), setSettings: vi.fn() }))

import { clampToDisplayBounds, containOnOneDisplay, followDisplayTarget } from './display-target-runtime'

const touched = (r: DisplayRect, displays = fakeScreen.getAllDisplays()): number =>
  displays.filter(
    (d) =>
      r.x < d.bounds.x + d.bounds.width &&
      d.bounds.x < r.x + r.width &&
      r.y < d.bounds.y + d.bounds.height &&
      d.bounds.y < r.y + r.height
  ).length

beforeEach(() => {
  fakeScreen = new FakeScreen()
})

describe('display-target runtime containment', () => {
  it('holds a first-paint rect built for another display inside the display it is placed on', () => {
    const stale = { x: BUILT_IN.bounds.width - 100, y: 0, width: 400, height: 40 }
    expect(touched(clampToDisplayBounds(stale, BUILT_IN as unknown as Electron.Display))).toBe(1)
  })

  it('moves a window straddling Built-in and Fold onto one of them, with one setBounds', () => {
    const win = fakeWindow({ x: 1700, y: 100, width: 300, height: 120 })
    followDisplayTarget(win)
    expect(touched(win.getBounds())).toBe(1)
    expect(win.calls).toHaveLength(process.platform === 'win32' ? 2 : 1)
  })

  it('leaves a window that already sits on one display alone', () => {
    const win = fakeWindow({ x: 600, y: 0, width: 400, height: 40 })
    followDisplayTarget(win)
    containOnOneDisplay(win)
    expect(win.calls).toHaveLength(0)
  })

  it('moves a window off an unplugged display onto a remaining one', () => {
    const win = fakeWindow({ x: 3200, y: 10, width: 300, height: 120 })
    fakeScreen.remove(FOLD)
    followDisplayTarget(win)
    expect(touched(win.getBounds())).toBe(1)
    expect(touched(win.getBounds(), [FOLD])).toBe(0)
  })

  it('keeps the bar in the menu-bar band of the top display (display bounds, not work area)', () => {
    const win = fakeWindow({ x: 500, y: TOP.bounds.y, width: 8, height: 2 })
    followDisplayTarget(win)
    expect(win.getBounds().y).toBe(TOP.bounds.y)
    expect(win.calls).toHaveLength(0)
  })

  it('applies the move twice on Windows (mixed DPI) and once on macOS', () => {
    const mac = fakeWindow({ x: 1700, y: 100, width: 300, height: 120 })
    containOnOneDisplay(mac, 'darwin')
    expect(mac.calls).toHaveLength(1)
    const win = fakeWindow({ x: 1700, y: 100, width: 300, height: 120 })
    containOnOneDisplay(win, 'win32')
    expect(win.calls).toHaveLength(2)
    expect(touched(win.getBounds())).toBe(1)
  })
})
