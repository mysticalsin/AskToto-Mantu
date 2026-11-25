import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prefFromDisplay } from '@shared/display-target'
import { createDisplayTarget } from '../display-target'
import { FOLD, TOP, FakeScreen, type FakeDisplay } from '../display-target-fake-screen.test'
import { HUD_BOTTOM_MARGIN, HUD_WINDOW_SIZE } from '../features/dictation-capture/hud-geometry'

const hoisted = vi.hoisted(() => ({ made: [] as unknown[] }))
const made = hoisted.made as FakeHud[]
class FakeHud {
  bounds = { x: 0, y: 0, width: 0, height: 0 }
  shown = 0
  webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn() }
  setBounds = (b: typeof this.bounds) => void (this.bounds = b)
  showInactive = () => void (this.shown += 1)
  setAlwaysOnTop = vi.fn()
  setIgnoreMouseEvents = vi.fn()
  setFocusable = vi.fn()
  setContentProtection = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  on = vi.fn()
  loadFile = vi.fn()
  loadURL = vi.fn()
  isDestroyed = () => false
  constructor() {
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

const make = (workArea?: () => FakeDisplay['workArea']) =>
  createDictationHudWindow({ platform: 'darwin', preload: 'p', devUrl: null, file: 'f', micWanted: () => false, workArea })

beforeEach(() => {
  made.length = 0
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

  it('in pointer mode follows the display under the pointer, even in its menu bar strip, with negative coordinates', () => {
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

  it('keeps the click-through, always-on-top and content-protected setup', () => {
    make().prepare()
    const w = made[0]!
    expect(w.setIgnoreMouseEvents).toHaveBeenCalledWith(true)
    expect(w.setContentProtection).toHaveBeenCalledWith(true)
    expect(w.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(w.setFocusable).toHaveBeenCalledWith(false)
  })
})
