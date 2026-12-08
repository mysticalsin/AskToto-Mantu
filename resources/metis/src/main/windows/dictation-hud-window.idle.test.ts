import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILT_IN, FakeScreen } from '../display-target-fake-screen.test'

/**
 * Idle HUD: no second renderer until a dictation needs one. A hidden window is destroyed.
 * METIS_PERF_IDLE_HUD_OFF=1 keeps the warm hidden window. METIS_PERF_CHROMIUM_IDLE_OFF=1
 * keeps background throttling off. Exact value `1` only.
 */
const hoisted = vi.hoisted(() => ({ made: [] as FakeHud[] }))

class FakeHud {
  visible = false
  destroyed = false
  webContents = {
    on: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    send: vi.fn(),
    setBackgroundThrottling: vi.fn()
  }
  setBounds = vi.fn()
  showInactive = (): void => {
    this.visible = true
  }
  isVisible = (): boolean => this.visible
  hide = (): void => {
    this.visible = false
  }
  setAlwaysOnTop = vi.fn()
  destroy = (): void => {
    this.destroyed = true
  }
  setIgnoreMouseEvents = vi.fn()
  setFocusable = vi.fn()
  setContentProtection = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  on = vi.fn()
  loadFile = vi.fn()
  loadURL = vi.fn()
  isDestroyed = (): boolean => this.destroyed
  constructor() {
    hoisted.made.push(this)
  }
}

vi.mock('electron', () => ({
  get BrowserWindow() {
    return FakeHud
  },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  session: {
    fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() })
  },
  get screen() {
    return fakeScreen
  }
}))
vi.mock('../dev-env', () => ({ devToolsEnabled: () => false }))

import { commandsWaitingForHud, createDictationHudWindow } from './dictation-hud-window'

let fakeScreen: FakeScreen
const made = hoisted.made

const make = (platform: NodeJS.Platform = 'darwin') =>
  createDictationHudWindow({
    platform,
    preload: 'p',
    devUrl: null,
    file: 'f',
    micWanted: () => false,
    workArea: () => BUILT_IN.workArea
  })

beforeEach(() => {
  made.length = 0
  fakeScreen = new FakeScreen()
  vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', '')
  vi.stubEnv('METIS_PERF_CHROMIUM_IDLE_OFF', '')
})

describe('dictation HUD stays unloaded while idle', () => {
  it('does not construct a window on prepare, on macOS or Windows', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      made.length = 0
      make(platform).prepare()
      expect(made).toHaveLength(0)
    }
  })

  it('treats only the exact value 1 as the warm-window kill switch', () => {
    for (const value of ['', '0', 'true', 'yes', ' 1']) {
      made.length = 0
      vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', value)
      make().prepare()
      expect(made).toHaveLength(0)
    }
  })

  it('prepares a hidden throttled window only when the warm kill switch is 1', () => {
    vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', '1')
    make().prepare()
    expect(made).toHaveLength(1)
    expect(made[0]!.visible).toBe(false)
    expect(made[0]!.webContents.setBackgroundThrottling).toHaveBeenCalledWith(true)
  })

  it('leaves the warm hidden window unthrottled when the chromium kill switch is 1', () => {
    vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', '1')
    vi.stubEnv('METIS_PERF_CHROMIUM_IDLE_OFF', '1')
    make().prepare()
    expect(made[0]!.webContents.setBackgroundThrottling).toHaveBeenCalledWith(false)
    vi.stubEnv('METIS_PERF_CHROMIUM_IDLE_OFF', 'true')
    made.length = 0
    make().prepare()
    expect(made[0]!.webContents.setBackgroundThrottling).toHaveBeenCalledWith(true)
  })

  it('creates on show, stays responsive, and destroys the renderer on hide', () => {
    const hud = make()
    hud.show()
    expect(made).toHaveLength(1)
    expect(made[0]!.visible).toBe(true)
    expect(made[0]!.webContents.setBackgroundThrottling).toHaveBeenCalledWith(false)
    expect(made[0]!.destroyed).toBe(false)
    expect(fakeScreen.listenerCount('display-removed')).toBe(1)
    hud.hide()
    expect(made[0]!.destroyed).toBe(true)
    expect(fakeScreen.listenerCount('display-removed')).toBe(0)
    hud.show()
    expect(made).toHaveLength(2)
    expect(made[1]!.destroyed).toBe(false)
    expect(made[1]!.visible).toBe(true)
  })

  it('keeps the same hidden window when the warm kill switch is 1', () => {
    vi.stubEnv('METIS_PERF_IDLE_HUD_OFF', '1')
    const hud = make()
    hud.show()
    hud.hide()
    expect(made).toHaveLength(1)
    expect(made[0]!.destroyed).toBe(false)
    expect(made[0]!.visible).toBe(false)
    expect(made[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true)
    hud.show()
    expect(made).toHaveLength(1)
    expect(made[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false)
  })

  it('does not create for cues, release, or disarm, and does create for a live turn', () => {
    const hud = make()
    hud.send({ type: 'cues', enabled: true })
    hud.send({ type: 'release' })
    hud.send({ type: 'disarm' })
    expect(made).toHaveLength(0)
    hud.send({ type: 'arm' })
    expect(made).toHaveLength(1)
    expect(made[0]!.webContents.setBackgroundThrottling).toHaveBeenCalledWith(false)
    hud.hide()
    expect(made[0]!.destroyed).toBe(true)
  })

  it('creates for open, seal, cancel, and view, and a second show does not add a window', () => {
    const hud = make()
    hud.send({ type: 'open', turnId: 't', maxMs: 1, warmMs: 0 })
    hud.show()
    expect(made).toHaveLength(1)
    hud.hide()
    hud.send({ type: 'seal', turnId: 't' })
    expect(made).toHaveLength(2)
    hud.hide()
    hud.send({ type: 'cancel', turnId: 't' })
    expect(made).toHaveLength(3)
    hud.hide()
    hud.send({ type: 'view', view: { state: 'listening', message: null } })
    expect(made).toHaveLength(4)
    expect(made.every((win, i) => i === 3 || win.destroyed)).toBe(true)
  })

  it('drops a queued arm when disarm arrives before the page has loaded', () => {
    expect(commandsWaitingForHud([{ type: 'arm' }], { type: 'disarm' })).toEqual([])
    expect(
      commandsWaitingForHud([{ type: 'arm' }, { type: 'open', turnId: 't', maxMs: 1, warmMs: 0 }], {
        type: 'disarm'
      })
    ).toEqual([
      { type: 'open', turnId: 't', maxMs: 1, warmMs: 0 },
      { type: 'disarm' }
    ])
  })

  it('hide with no window, and a cues command after destroy, does not throw', () => {
    const hud = make()
    expect(() => hud.hide()).not.toThrow()
    hud.show()
    hud.hide()
    expect(made[0]!.destroyed).toBe(true)
    expect(() => hud.send({ type: 'cues', enabled: false })).not.toThrow()
    expect(made).toHaveLength(1)
  })

  it('toggles click-through off ONLY while meetingDock or whisper is active and restores click-through on dismiss', () => {
    const hud = make()
    hud.show()
    const win = made[0]!
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true)

    hud.send({
      type: 'whisper',
      whisper: { heard: 'metis', written: 'Métis', undoId: 'u1' }
    })
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false)

    hud.send({ type: 'whisper', whisper: null })
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true)

    hud.send({
      type: 'meetingDock',
      dock: { active: true, paused: false, elapsedSec: 12, speaker: 'me', level: 0.4 }
    })
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false)

    hud.send({ type: 'meetingDock', dock: null })
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true)
  })

  it('configurePresentation stores live style without spawning an idle window', () => {
    const hud = make()
    hud.configurePresentation({
      presentation: {
        style: 'glass',
        pillLayout: 'glass',
        glassTint: 'mint',
        glassSize: 'large',
        glassIdleOpacity: 0.75,
        edgeSide: 'bottom'
      },
      displayId: '2',
      menuBarActivityGlyph: true
    })
    expect(made).toHaveLength(0)
  })

  it('wires notchEars, preview, dismiss, and new presence styles without breaking idle click-through', () => {
    const hud = make()
    hud.send({ type: 'notchEars', notchEars: null })
    hud.send({ type: 'preview', text: 'partial words' })
    hud.send({ type: 'dismiss', style: 'poof' })
    expect(made).toHaveLength(0)

    hud.send({
      type: 'notchEars',
      notchEars: { active: true, elapsedSec: 42, micLabel: 'Built-in', paused: false, systemAudio: true }
    })
    expect(made).toHaveLength(1)
    expect(made[0]!.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true)
    hud.hide()
  })
})
