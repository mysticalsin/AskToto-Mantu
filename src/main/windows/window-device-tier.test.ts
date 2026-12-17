import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILT_IN, FakeScreen } from '../display-target-fake-screen.test'

/**
 * 004 FR-002: the coach window and the dictation HUD pass the device tier to their preloads as an additional
 * argument on Windows. Elsewhere the webPreferences carry no additionalArguments key at all.
 */
const hoisted = vi.hoisted(() => ({
  options: [] as Array<{ webPreferences: Record<string, unknown> }>,
  tierArgs: [] as string[]
}))

class FakeWindow {
  webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn(), send: vi.fn(), setBackgroundThrottling: vi.fn() }
  constructor(options: { webPreferences: Record<string, unknown> }) {
    hoisted.options.push(options)
  }
  setBounds = vi.fn()
  showInactive = vi.fn()
  isVisible = (): boolean => false
  hide = vi.fn()
  setAlwaysOnTop = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  setIgnoreMouseEvents = vi.fn()
  setFocusable = vi.fn()
  setContentProtection = vi.fn()
  destroy = vi.fn()
  on = vi.fn()
  loadFile = vi.fn()
  loadURL = vi.fn()
  isDestroyed = (): boolean => false
}

vi.mock('electron', () => ({
  get BrowserWindow() {
    return FakeWindow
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
vi.mock('../features/links/install-link-policy', () => ({ installLinkPolicy: vi.fn() }))
vi.mock('../overlay-workspace-pinning', () => ({ pinWindowOnAllWorkspaces: vi.fn() }))
vi.mock('../renderer-device-tier', () => ({ rendererDeviceTierArgs: () => hoisted.tierArgs }))

import { createCoachWindow } from './coach-window'
import { createDictationHudWindow } from './dictation-hud-window'

let fakeScreen: FakeScreen

beforeEach(() => {
  hoisted.options.length = 0
  hoisted.tierArgs = []
  fakeScreen = new FakeScreen()
})

const coach = (): Record<string, unknown> => {
  createCoachWindow({
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    preload: 'p',
    devUrl: null,
    file: 'f',
    contentProtection: false
  })
  return hoisted.options[0]!.webPreferences
}

const hud = (): Record<string, unknown> => {
  createDictationHudWindow({
    platform: 'win32',
    preload: 'p',
    devUrl: null,
    file: 'f',
    micWanted: () => false,
    workArea: () => BUILT_IN.workArea
  }).show()
  return hoisted.options[0]!.webPreferences
}

describe('004-US2-AS6: the device tier reaches the coach window and the dictation HUD', () => {
  it('004-US2-AS6: coach window webPreferences carry the tier argument when main has one', () => {
    hoisted.tierArgs = ['--metis-device-tier=low-end']
    expect(coach().additionalArguments).toEqual(['--metis-device-tier=low-end'])
  })

  it('004-US2-AS6: dictation HUD webPreferences carry the tier argument when main has one', () => {
    hoisted.tierArgs = ['--metis-device-tier=ultra-low-end']
    const prefs = hud()
    expect(prefs.additionalArguments).toEqual(['--metis-device-tier=ultra-low-end'])
    expect(prefs.preload).toBe('p')
    expect(prefs.backgroundThrottling).toBe(false)
  })

  it('004-US2-AS6: with no tier argument (non-Windows) neither window gets an additionalArguments key', () => {
    expect('additionalArguments' in coach()).toBe(false)
    hoisted.options.length = 0
    expect('additionalArguments' in hud()).toBe(false)
  })
})
