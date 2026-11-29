import { afterEach, describe, expect, it, vi } from 'vitest'
import { isSafeAccelerator } from './accelerator'
import { HOME_IPC, HOME_WINDOW_CHANNELS } from './home'
import { HOME_WINDOW_FEATURE, HomeWindowSettingsShape } from './home-window-settings'
import { BaseSettingsSchema, DEFAULT_SHORTCUTS, HOTKEY_ACTIONS } from './ipc'
import { findSetting } from './settings-registry'

describe('Home contract (G51)', () => {
  it('Home window channels are the home:* channels minus the overlay open and the main push', () => {
    for (const channel of HOME_WINDOW_CHANNELS) expect(channel.startsWith('home:')).toBe(true)
    expect(HOME_WINDOW_CHANNELS).not.toContain(HOME_IPC.open)
    expect(HOME_WINDOW_CHANNELS).not.toContain(HOME_IPC.changed)
    expect(new Set(Object.values(HOME_IPC)).size).toBe(Object.values(HOME_IPC).length)
  })
})

describe('Home shortcut (G51, R053)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('macOS default is Control+Command+A, a safe accelerator with its own Settings row', () => {
    expect(isSafeAccelerator(DEFAULT_SHORTCUTS.home)).toBe(true)
    expect(HOTKEY_ACTIONS).toContain('home')
    expect(HOTKEY_ACTIONS).not.toContain('agenda')
    // Every bindable action keeps its Settings order; Home is appended, nothing else moved.
    expect(HOTKEY_ACTIONS.slice(0, 16)).toEqual([
      'ask',
      'hide',
      'reset',
      'toggle-listen',
      'metis-command',
      'capture',
      'factcheck',
      'whatnext',
      'explain',
      'summarize',
      'spotlight-ref',
      'scroll-up',
      'scroll-down',
      'scroll-left',
      'scroll-right',
      'settings'
    ])
  })

  it('pins the platform: Control+Command+A on macOS, Alt+Shift+H on Windows and Linux', async () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    vi.resetModules()
    expect((await import('./ipc')).DEFAULT_SHORTCUTS.home).toBe('Control+Command+A')
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    vi.resetModules()
    const win = (await import('./ipc')).DEFAULT_SHORTCUTS.home
    expect(win).toBe('Alt+Shift+H')
    expect(isSafeAccelerator(win)).toBe(true)
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    vi.resetModules()
    expect((await import('./ipc')).DEFAULT_SHORTCUTS.home).toBe('Alt+Shift+H')
  })

  it('no default binding collides with another default on the same platform', () => {
    const bound = Object.values(DEFAULT_SHORTCUTS).filter(Boolean)
    expect(new Set(bound).size).toBe(bound.length)
  })
})

describe('Home geometry setting (G51, R054)', () => {
  it('is a registered, main-only setting that loads empty when missing or malformed', () => {
    expect(HOME_WINDOW_FEATURE.mainOnlyKeys).toEqual(['homeBoundsByDisplay'])
    const entry = findSetting('homeBoundsByDisplay')
    expect(entry?.owner).toBe('home-window')
    expect(entry?.mainOnly).toBe(true)
    expect(HomeWindowSettingsShape.homeBoundsByDisplay.parse(undefined)).toEqual({})
    expect(HomeWindowSettingsShape.homeBoundsByDisplay.parse({ '1': { x: 5 } })).toEqual({})
    const ok = { '1': { x: 0.1, y: 0.1, width: 0.5, height: 0.5, at: 3 } }
    expect(HomeWindowSettingsShape.homeBoundsByDisplay.parse(ok)).toEqual(ok)
    expect(BaseSettingsSchema.shape).toHaveProperty('homeBoundsByDisplay')
  })
})
