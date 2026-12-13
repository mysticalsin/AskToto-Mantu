import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prefFromDisplay, type DisplayRect } from '@shared/display-target'
import { createDisplayTarget } from '../display-target'
import { BUILT_IN, FOLD, TOP, FakeScreen, type FakeDisplay } from '../display-target-fake-screen.test'
import { HUD_BOTTOM_MARGIN, HUD_WINDOW_SIZE, hudPlacement } from '../features/dictation-capture/hud-geometry'
import { windowPolicy } from '@shared/window-layering'

const hoisted = vi.hoisted(() => ({ made: [] as unknown[], hiddenScale: 1 }))
const made = hoisted.made as FakeHud[]
class FakeHud {
  bounds = { x: 0, y: 0, width: 0, height: 0 }
  shown = 0
  visible = false
  events: string[] = []
  webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn() }
  setBounds = (b: typeof this.bounds) => {
    // A hidden Windows HWND still belongs to the primary monitor. setBounds before show
    // comes back scaled by that monitor; after showInactive the target display's DPI sticks.
    const scale = this.visible ? 1 : hoisted.hiddenScale
    this.bounds = {
      x: b.x,
      y: b.y,
      width: Math.round(b.width * scale),
      height: Math.round(b.height * scale)
    }
    this.events.push('bounds')
  }
  showInactive = () => {
    this.shown += 1
    this.visible = true
    this.events.push('show')
  }
  isVisible = () => this.visible
  hide = () => void (this.visible = false)
  setAlwaysOnTop = vi.fn()
  destroyed = false
  destroy = (): void => {
    this.destroyed = true
  }
  setIgnoreMouseEvents = vi.fn()
  setFocusable = vi.fn()
  setContentProtection = vi.fn()
  constructed: { x?: number; y?: number; width?: number; height?: number } = {}
  setVisibleOnAllWorkspaces = vi.fn(() => {
    // Electron on macOS shows a hidden window when this is called.
    this.visible = true
    this.events.push('workspaces')
  })
  on = vi.fn()
  loadFile = vi.fn()
  loadURL = vi.fn()
  isDestroyed = () => false
  constructor(opts?: { x?: number; y?: number; width?: number; height?: number }) {
    this.constructed = opts ?? {}
    hoisted.made.push(this)
  }
}
let fakeScreen: FakeScreen
vi.mock('electron', () => ({
  get BrowserWindow() {
    return FakeHud
  },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }) },
  get screen() {
    return fakeScreen
  }
}))
vi.mock('../dev-env', () => ({ devToolsEnabled: () => false }))

import { createDictationHudWindow } from './dictation-hud-window'

const make = (workArea?: () => FakeDisplay['workArea'], platform: NodeJS.Platform = 'darwin') =>
  createDictationHudWindow({
    platform,
    preload: 'p',
    devUrl: null,
    file: 'f',
    micWanted: () => false,
    workArea
  })

beforeEach(() => {
  made.length = 0
  hoisted.hiddenScale = 1
  fakeScreen = new FakeScreen()
})

describe('dictation HUD placement', () => {
  it('sits bottom centre of Fold when Fold is chosen, wherever the pointer is', () => {
    const target = createDisplayTarget<FakeDisplay>({ screen: fakeScreen, readPref: () => prefFromDisplay(FOLD) })
    fakeScreen.pointer = { x: 0, y: -500 }
    const hud = make(() => target.current().workArea)
    hud.show()
    const b = made[0]!.bounds
    expect(b.x + b.width / 2).toBe(FOLD.workArea.x + FOLD.workArea.width / 2)
    expect(b.y + b.height).toBe(FOLD.workArea.y + FOLD.workArea.height - HUD_BOTTOM_MARGIN)
    expect(b.width).toBe(HUD_WINDOW_SIZE.width)
    expect(made[0]!.shown).toBe(1)
  })

  it('in pointer mode follows the display under the pointer, even in its menu bar strip (negative coordinates)', () => {
    const hud = make()
    fakeScreen.pointer = { x: 500, y: -1078 }
    hud.show()
    const b = made[0]!.bounds
    expect(b.y).toBeLessThan(0)
    expect(b.x + b.width / 2).toBe(TOP.workArea.x + TOP.workArea.width / 2)
    expect(b.y + b.height).toBe(TOP.workArea.y + TOP.workArea.height - HUD_BOTTOM_MARGIN)
    fakeScreen.pointer = { x: 2000, y: 400 }
    hud.show()
    expect(made[0]!.bounds.x).toBeGreaterThan(FOLD.bounds.x)
  })

  it('is born hidden at the bottom centre of the display under the pointer, on macOS and Windows', () => {
    vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', '1')
    const expectBorn = (platform: NodeJS.Platform): void => {
      made.length = 0
      createDictationHudWindow({
        platform,
        preload: 'p',
        devUrl: null,
        file: 'f',
        micWanted: () => false
      }).prepare()
      const w = made[0]!
      const expected = hudPlacement([BUILT_IN.workArea], { x: BUILT_IN.workArea.x, y: BUILT_IN.workArea.y })
      expect(w.visible).toBe(false)
      expect(w.events).not.toContain('workspaces')
      expect(w.constructed).toMatchObject(expected)
    }
    expectBorn('darwin')
    expectBorn('win32')
    vi.unstubAllEnvs()
  })

  it('stays hidden when the screen cannot be read, then show places it before revealing it', () => {
    vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', '1')
    fakeScreen.getCursorScreenPoint = () => {
      throw new Error('no display')
    }
    const hud = make()
    hud.prepare()
    const w = made[0]!
    expect(w.visible).toBe(false)
    expect(w.events).not.toContain('workspaces')
    expect(w.constructed.x).toBeUndefined()
    fakeScreen.getCursorScreenPoint = () => fakeScreen.pointer
    hud.show()
    const expected = hudPlacement([BUILT_IN.workArea], { x: BUILT_IN.workArea.x, y: BUILT_IN.workArea.y })
    expect(w.visible).toBe(true)
    expect(w.bounds).toMatchObject(expected)
    expect(w.events.indexOf('bounds')).toBeLessThan(w.events.indexOf('workspaces'))
    expect(w.events.indexOf('workspaces')).toBeLessThan(w.events.indexOf('show'))
    vi.unstubAllEnvs()
  })

  it('keeps the click-through, always-on-top and content-protected setup', () => {
    make().show()
    const w = made[0]!
    expect(w.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
    expect(w.setContentProtection).toHaveBeenCalledWith(true)
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver', windowPolicy('dictation-hud').relativeLevel)
    expect(w.setFocusable).toHaveBeenCalledWith(false)
  })
})

describe('dictation HUD stays on one display (F11)', () => {
  const intersects = (a: DisplayRect, b: DisplayRect): boolean =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  const displaysTouched = (r: DisplayRect): number =>
    [BUILT_IN, TOP, FOLD].filter((d) => intersects(r, d.bounds)).length

  it('never straddles two displays when the work area it is given is stale (spans Built-in and Fold)', () => {
    // A work area computed for another display's size and scale: 3000 wide from x=300 centres across the gap.
    const hud = make(() => ({ x: 300, y: 100, width: 3000, height: 800 }))
    hud.show()
    const b = made[0]!.bounds
    expect(displaysTouched(b)).toBe(1)
  })

  it('sets its bounds before it is shown', () => {
    const hud = make()
    hud.show()
    expect(made[0]!.events).toEqual(['bounds', 'workspaces', 'show'])
  })

  it('corrects Windows per-monitor DPI after the HUD is shown, including a later hide and show', () => {
    hoisted.hiddenScale = 2
    fakeScreen.pointer = { x: 2000, y: 400 }
    const hud = make(undefined, 'win32')
    hud.show()
    const shown = made[0]!
    const expected = {
      x: Math.round(FOLD.workArea.x + (FOLD.workArea.width - HUD_WINDOW_SIZE.width) / 2),
      y: FOLD.workArea.y + FOLD.workArea.height - HUD_WINDOW_SIZE.height - HUD_BOTTOM_MARGIN,
      width: HUD_WINDOW_SIZE.width,
      height: HUD_WINDOW_SIZE.height
    }
    expect(shown.bounds).toEqual(expected)
    expect(shown.events.indexOf('show')).toBeLessThan(shown.events.lastIndexOf('bounds'))
    hud.hide()
    expect(shown.destroyed).toBe(true)
    hud.show()
    const again = made[made.length - 1]!
    expect(again).not.toBe(shown)
    expect(again.bounds).toEqual(expected)
    expect(again.events.indexOf('show')).toBeLessThan(again.events.lastIndexOf('bounds'))
  })

  it('follows a display unplug while it is visible, ending on a remaining display', () => {
    fakeScreen.pointer = { x: 2000, y: 400 }
    const hud = make()
    hud.show()
    expect(made[0]!.bounds.x).toBeGreaterThan(FOLD.bounds.x)
    fakeScreen.remove(FOLD)
    fakeScreen.pointer = { x: 400, y: 400 }
    fakeScreen.emit('display-metrics-changed')
    const b = made[0]!.bounds
    expect(intersects(b, FOLD.bounds)).toBe(false)
    expect(displaysTouched(b)).toBe(1)
  })

  it('removes its screen listeners on dispose', () => {
    const hud = make()
    hud.show()
    expect(fakeScreen.listenerCount('display-removed')).toBe(1)
    hud.dispose()
    for (const e of ['display-added', 'display-removed', 'display-metrics-changed']) {
      expect(fakeScreen.listenerCount(e)).toBe(0)
    }
  })

  it('pins on all macOS workspaces only once across repeated show calls', () => {
    vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', '1')
    try {
      const hud = make(undefined, 'darwin')
      hud.show()
      hud.hide()
      hud.show()
      expect(made).toHaveLength(1)
      expect(made[0]!.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('converts physical-pixel Windows caret anchors via screenToDipRect before matching a display', () => {
    // 1.5x primary display: physical x=1920 maps to DIP x=1280 (still on BUILT_IN, not FOLD at DIP x=1512).
    const screenToDipRect = vi.fn((_win: unknown, r: DisplayRect) => ({
      x: Math.round(r.x / 1.5),
      y: Math.round(r.y / 1.5),
      width: Math.max(1, Math.round(r.width / 1.5)),
      height: Math.max(1, Math.round(r.height / 1.5))
    }))
    ;(fakeScreen as FakeScreen & { screenToDipRect?: typeof screenToDipRect }).screenToDipRect = screenToDipRect
    fakeScreen.pointer = { x: 2000, y: 400 }
    const hud = make(undefined, 'win32')
    hud.setCaretAnchor?.({ x: 1920, y: 300, width: 3, height: 24, unit: 'px' })
    hud.show()
    expect(screenToDipRect).toHaveBeenCalledWith(null, { x: 1920, y: 300, width: 3, height: 24 })
    const b = made[0]!.bounds
    expect(b.x).toBeGreaterThanOrEqual(BUILT_IN.workArea.x)
    expect(b.x + b.width).toBeLessThanOrEqual(BUILT_IN.workArea.x + BUILT_IN.workArea.width)
  })
})
