import { describe, expect, it } from 'vitest'
import {
  hideParkWindowOpacity,
  rightEdgeSidecarBounds,
  settingsOpenRect,
  type DisplayMetrics,
  type Rect
} from './geometry'
import {
  applyRestChrome,
  applySettingsSurfaceChrome,
  fitSettingsSurface,
  openOverlaySettingsSurface,
  revealOverlaySurface,
  skipUnchangedChrome,
  type OverlaySurfaceWindow
} from './overlay-surface'
import {
  OVERLAY_REST_BACKGROUND,
  SETTINGS_SURFACE_BACKGROUND,
  SETTINGS_WINDOW_MIN,
  settingsContentHeight
} from '@shared/settings-bounds'

/**
 * M2-0431 — no hard cuts on reveal, park or Settings. A mock window records every native call in order: a
 * window raised to opacity 1 (or given the opaque Settings background) before its setBounds paints its old
 * frame, then jumps. `applyChrome` mirrors main's applyOverlaySurfaceChrome: Settings glass at opacity 1, or
 * the transparent rest at the Hide park opacity (0 parked, 1 revealed).
 */
const DISPLAY: DisplayMetrics = {
  bounds: { x: 0, y: 0, width: 1800, height: 1169 },
  workArea: { x: 0, y: 39, width: 1800, height: 1130 },
  hasNotch: true,
  notchWidth: 200,
  menuBarHeight: 39,
  source: 'helper'
}

const PARKED_HIDE: Rect = { x: 896, y: 0, width: 8, height: 2 }
const REVEALED_BAR: Rect = { x: 460, y: 39, width: 880, height: 120 }

interface MockState {
  bounds: Rect
  opacity: number
  background: string
  visible: boolean
  /** Electron refuses setBounds below this. 0 means no floor yet. */
  minWidth: number
  minHeight: number
}

function mockWindow(start: Partial<MockState> = {}): { w: OverlaySurfaceWindow; calls: string[]; state: MockState } {
  const calls: string[] = []
  const state: MockState = {
    bounds: PARKED_HIDE,
    opacity: 0,
    background: OVERLAY_REST_BACKGROUND,
    visible: true,
    minWidth: 0,
    minHeight: 0,
    ...start
  }
  const w: OverlaySurfaceWindow = {
    getBounds: () => ({ ...state.bounds }),
    setMinimumSize: (width, height) => {
      calls.push(`setMinimumSize:${width}x${height}`)
      state.minWidth = width
      state.minHeight = height
    },
    setBounds: (next) => {
      calls.push('setBounds')
      state.bounds = {
        ...next,
        width: Math.max(next.width, state.minWidth),
        height: Math.max(next.height, state.minHeight)
      }
    },
    isVisible: () => state.visible,
    showInactive: () => {
      calls.push('showInactive')
      state.visible = true
    },
    getOpacity: () => state.opacity,
    setOpacity: (value) => {
      calls.push(`setOpacity:${value}`)
      state.opacity = value
    },
    // Electron reports #RRGGBB without alpha.
    getBackgroundColor: () => state.background.slice(0, 7).toUpperCase(),
    setBackgroundColor: (color) => {
      calls.push(`setBackgroundColor:${color}`)
      state.background = color
    }
  }
  return { w, calls, state }
}

function chromeFor(w: OverlaySurfaceWindow, surface: { settingsOpen: boolean; parked: boolean }): () => void {
  return () => {
    const chrome = skipUnchangedChrome(w)
    if (surface.settingsOpen) {
      applySettingsSurfaceChrome(chrome)
      return
    }
    chrome.setBackgroundColor(OVERLAY_REST_BACKGROUND)
    chrome.setOpacity(hideParkWindowOpacity('hide', surface.parked))
  }
}

const REVEALED = { settingsOpen: false, parked: false }
const PARKED = { settingsOpen: false, parked: true }
const SETTINGS = { settingsOpen: true, parked: false }

const before = (calls: string[], first: string, second: string): void => {
  expect(calls).toContain(first)
  expect(calls).toContain(second)
  expect(calls.indexOf(first)).toBeLessThan(calls.indexOf(second))
}

describe('M2-0431 reveal sets bounds before opacity 1 (no hard cut)', () => {
  it('a parked top-center Hide gets its revealed bounds before it becomes visible', () => {
    const { w, calls, state } = mockWindow()
    revealOverlaySurface(w, REVEALED_BAR, chromeFor(w, REVEALED))
    before(calls, 'setBounds', 'setOpacity:1')
    expect(state.bounds).toEqual(REVEALED_BAR)
    expect(state.opacity).toBe(1)
  })

  it('a tray-hidden window is resized before it is shown and before opacity 1', () => {
    const { w, calls } = mockWindow({ visible: false })
    revealOverlaySurface(w, REVEALED_BAR, chromeFor(w, REVEALED))
    before(calls, 'setBounds', 'showInactive')
    before(calls, 'showInactive', 'setOpacity:1')
  })

  it('a parked right-edge Hide band gets the drawer bounds before opacity 1', () => {
    const drawer = rightEdgeSidecarBounds(DISPLAY, { open: true })
    const { w, calls, state } = mockWindow({ bounds: { x: 1796, y: 263, width: 4, height: 560 } })
    revealOverlaySurface(w, drawer, chromeFor(w, REVEALED))
    before(calls, 'setBounds', 'setOpacity:1')
    expect(state.bounds).toEqual(drawer)
  })

  it('an already-revealed bar re-applies no bounds, background or opacity', () => {
    const { w, calls } = mockWindow({ bounds: REVEALED_BAR, opacity: 1 })
    chromeFor(w, REVEALED)()
    calls.length = 0
    revealOverlaySurface(w, REVEALED_BAR, chromeFor(w, REVEALED))
    expect(calls).toEqual([])
  })
})

describe('M2-0431 applyOverlaySurfaceChrome skips unchanged values', () => {
  it('re-applying the same chrome makes no native call', () => {
    const { w, calls } = mockWindow({ opacity: 0 })
    chromeFor(w, PARKED)()
    calls.length = 0
    chromeFor(w, PARKED)()
    expect(calls).toEqual([])
  })

  it('distinguishes opaque #000000 from transparent #00000000 in both directions', () => {
    const { w, calls, state } = mockWindow({ opacity: 1, background: '#000000' })
    const chrome = skipUnchangedChrome(w)
    chrome.setBackgroundColor('#000000')
    chrome.setBackgroundColor(OVERLAY_REST_BACKGROUND)
    chrome.setBackgroundColor(OVERLAY_REST_BACKGROUND)
    chrome.setBackgroundColor('#000000')
    expect(calls).toEqual([
      'setBackgroundColor:#000000',
      `setBackgroundColor:${OVERLAY_REST_BACKGROUND}`,
      'setBackgroundColor:#000000'
    ])
    expect(state.background).toBe('#000000')
  })

  it('a changed value is still applied once, then skipped', () => {
    const { w, calls } = mockWindow({ opacity: 1, background: SETTINGS_SURFACE_BACKGROUND })
    chromeFor(w, PARKED)()
    expect(calls).toEqual([`setBackgroundColor:${OVERLAY_REST_BACKGROUND}`, 'setOpacity:0'])
    chromeFor(w, PARKED)()
    expect(calls).toHaveLength(2)
  })

  it('a window whose background cannot be read still gets its chrome', () => {
    const { w, calls } = mockWindow()
    w.getBackgroundColor = () => {
      throw new Error('headless')
    }
    skipUnchangedChrome(w).setBackgroundColor(OVERLAY_REST_BACKGROUND)
    expect(calls).toEqual([`setBackgroundColor:${OVERLAY_REST_BACKGROUND}`])
  })
})

describe('M2-0431 Settings never shows an opaque slab before its resize', () => {
  it('opening Settings from a parked Hide resizes before opacity 1', () => {
    const rect = settingsOpenRect(DISPLAY, 8)
    const { w, calls, state } = mockWindow()
    openOverlaySettingsSurface(w, rect, chromeFor(w, SETTINGS))
    before(calls, 'setBounds', 'setOpacity:1')
    expect(state.bounds).toEqual(rect)
  })

  it('opening Settings from a revealed bar resizes and keeps the window transparent', () => {
    const { w, calls } = mockWindow({ bounds: REVEALED_BAR, opacity: 1 })
    chromeFor(w, REVEALED)()
    calls.length = 0
    openOverlaySettingsSurface(w, settingsOpenRect(DISPLAY, 8), chromeFor(w, SETTINGS))
    expect(calls).toEqual([`setMinimumSize:${SETTINGS_WINDOW_MIN.width}x${SETTINGS_WINDOW_MIN.height}`, 'setBounds'])
  })

  it('clamps Settings width and minimum width on a narrow scaled Windows display', () => {
    const scaledLaptop: DisplayMetrics = {
      bounds: { x: 0, y: 0, width: 853, height: 480 },
      workArea: { x: 0, y: 0, width: 853, height: 440 },
      hasNotch: false,
      notchWidth: 0,
      menuBarHeight: 0,
      source: 'heuristic'
    }
    const open = settingsOpenRect(scaledLaptop, 8)
    expect(open.width).toBe(837)
    expect(open.x).toBe(8)
    expect(open.x + open.width).toBeLessThanOrEqual(scaledLaptop.workArea.width)
    const { w, state } = mockWindow()
    const fitted = fitSettingsSurface(open, scaledLaptop.workArea.height, 44)
    openOverlaySettingsSurface(w, fitted, chromeFor(w, SETTINGS), scaledLaptop.workArea.height)
    expect(state.minWidth).toBe(837)
    expect(state.bounds.width).toBe(837)
  })
})

describe('Settings paints on the sheet, never as a window fill (black box behind the rounded sheet)', () => {
  // The window is frameless and transparent: an opaque window fill paints the gutter, the sheet's corner
  // wedges and its shadow area as a near-black rectangle. The sheet frame carries #120022 instead.
  const opaqueCalls = (calls: string[]): string[] =>
    calls.filter((c) => c.startsWith('setBackgroundColor:') && c !== `setBackgroundColor:${OVERLAY_REST_BACKGROUND}`)

  it.each([
    ['a parked Hide', mockWindow()],
    ['a revealed bar', mockWindow({ bounds: REVEALED_BAR, opacity: 1 })],
    [
      'a window still carrying a leftover opaque fill',
      mockWindow({ opacity: 1, background: SETTINGS_SURFACE_BACKGROUND })
    ]
  ])('opening Settings from %s never sets an opaque window background', (_name, { w, calls, state }) => {
    openOverlaySettingsSurface(w, settingsOpenRect(DISPLAY, 8), chromeFor(w, SETTINGS))
    expect(opaqueCalls(calls)).toEqual([])
    expect(state.background).toBe(OVERLAY_REST_BACKGROUND)
    expect(state.opacity).toBe(1)
  })

  it('the Settings chrome setter itself is transparent at opacity 1', () => {
    const { w, state } = mockWindow({ opacity: 0, background: SETTINGS_SURFACE_BACKGROUND })
    applySettingsSurfaceChrome(skipUnchangedChrome(w))
    expect(state).toMatchObject({ background: OVERLAY_REST_BACKGROUND, opacity: 1 })
  })
})

describe('M2-0431 leaving Settings for the Hide park is never shown at the Settings size', () => {
  // Packaged OV-BG (Windows run 36727727804): leaveSettingsSurface applied the rest background while the window
  // was still 880×800 at opacity 1, then setWindowMode parked it: one call at opacity 1 off its turn's target.
  it('drops to opacity 0 before the rest background and the park bounds', () => {
    const settings = settingsOpenRect(DISPLAY, 8)
    const { w, calls, state } = mockWindow({ bounds: settings, opacity: 1, background: SETTINGS_SURFACE_BACKGROUND })
    const shownOffTarget: string[] = []
    const record =
      <A extends unknown[]>(name: string, call: (...args: A) => void) =>
      (...args: A) => {
        call(...args)
        if (
          state.opacity === 1 &&
          (state.bounds.width !== PARKED_HIDE.width || state.bounds.height !== PARKED_HIDE.height)
        ) {
          shownOffTarget.push(name)
        }
      }
    w.setOpacity = record('setOpacity', w.setOpacity)
    w.setBackgroundColor = record('setBackgroundColor', w.setBackgroundColor)
    w.setBounds = record('setBounds', w.setBounds)

    applyRestChrome(skipUnchangedChrome(w), OVERLAY_REST_BACKGROUND, hideParkWindowOpacity('hide', true)) // leaveSettingsSurface
    w.setBounds(PARKED_HIDE) // setWindowMode → commitParkedOverlayBounds

    before(calls, 'setOpacity:0', `setBackgroundColor:${OVERLAY_REST_BACKGROUND}`)
    expect(shownOffTarget).toEqual([])
    expect(state).toMatchObject({ bounds: PARKED_HIDE, opacity: 0, background: OVERLAY_REST_BACKGROUND })
  })

  it('a revealed bar keeps opacity 1 and only its background changes', () => {
    const { w, calls } = mockWindow({ bounds: REVEALED_BAR, opacity: 1, background: SETTINGS_SURFACE_BACKGROUND })
    applyRestChrome(skipUnchangedChrome(w), OVERLAY_REST_BACKGROUND, hideParkWindowOpacity('hide', false))
    expect(calls).toEqual([`setBackgroundColor:${OVERLAY_REST_BACKGROUND}`])
  })
})

describe('M2-0431 Settings opens at the height its content resize keeps (no size cut at opacity 1)', () => {
  // Packaged OV-BG (Windows, 1024×768 runner): Settings opened at 880×800 on a 720 px work area, then the
  // renderer's first content resize hugged it to the work-area cap while it was already at opacity 1.
  const WINDOWS_RUNNER: DisplayMetrics = {
    bounds: { x: 0, y: 0, width: 1024, height: 768 },
    workArea: { x: 0, y: 0, width: 1024, height: 720 },
    hasNotch: false,
    notchWidth: 0,
    menuBarHeight: 0,
    source: 'heuristic'
  }
  const BAR_MIN_HEIGHT = 44 // main's resize floor
  // A notched Mac whose work area cannot hold 800. islandSafeTop is workArea.y (39).
  const SHORT_MAC: DisplayMetrics = {
    bounds: { x: 0, y: 0, width: 1440, height: 760 },
    workArea: { x: 0, y: 39, width: 1440, height: 700 },
    hasNotch: true,
    notchWidth: 200,
    menuBarHeight: 39,
    source: 'helper'
  }

  /** Tray Settings, then windowMode('settings') and the content resize, as main runs them.
   *  The window already has the 880×800 floor Electron keeps until setMinimumSize lowers it. */
  function openAndHug(
    display: DisplayMetrics,
    reportedHeight: number
  ): { resizedAtOpacity1: Rect[]; state: MockState; calls: string[]; fitted: Rect } {
    const open = settingsOpenRect(display, 8)
    const wa = display.workArea.height
    const { w, state, calls } = mockWindow()
    state.minWidth = SETTINGS_WINDOW_MIN.width
    state.minHeight = SETTINGS_WINDOW_MIN.height
    const resizedAtOpacity1: Rect[] = []
    const setBounds = w.setBounds
    w.setBounds = (next, animate) => {
      const changed = next.width !== state.bounds.width || next.height !== state.bounds.height
      if (changed && state.opacity === 1) resizedAtOpacity1.push({ ...next })
      setBounds(next, animate)
    }
    const fitted = fitSettingsSurface(open, wa, BAR_MIN_HEIGHT)
    // applySettingsSurface, then the renderer's windowMode('settings')
    openOverlaySettingsSurface(w, fitted, chromeFor(w, SETTINGS), wa)
    openOverlaySettingsSurface(w, fitted, chromeFor(w, SETTINGS), wa)
    const hug = fitSettingsSurface(open, wa, BAR_MIN_HEIGHT, settingsContentHeight(reportedHeight))
    if (hug.height !== state.bounds.height) w.setBounds(hug, false)
    return { resizedAtOpacity1, state, calls, fitted }
  }

  function expectFittedMinimum(state: MockState, calls: string[], fitted: Rect, workArea: Rect): void {
    const minCall = calls.findIndex((call) => call.startsWith('setMinimumSize:'))
    const boundsCall = calls.indexOf('setBounds')
    expect(minCall).toBeGreaterThanOrEqual(0)
    expect(minCall).toBeLessThan(boundsCall)
    expect(state.bounds.height).toBe(fitted.height)
    expect(state.bounds.height).toBeLessThan(SETTINGS_WINDOW_MIN.height)
    expect(state.minWidth).toBe(SETTINGS_WINDOW_MIN.width)
    expect(state.minHeight).toBe(fitted.height)
    expect(state.bounds.width).toBe(SETTINGS_WINDOW_MIN.width)
    expect(state.bounds.y + state.bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height)
    expect(calls[minCall]).toBe(`setMinimumSize:${SETTINGS_WINDOW_MIN.width}x${fitted.height}`)
  }

  it('a display shorter than 800 px opens Settings at the work-area cap and never resizes it while shown', () => {
    const { resizedAtOpacity1, state, calls, fitted } = openAndHug(WINDOWS_RUNNER, 325)
    expect(resizedAtOpacity1).toEqual([])
    expect(fitted.height).toBe(WINDOWS_RUNNER.workArea.height - 48)
    expectFittedMinimum(state, calls, fitted, WINDOWS_RUNNER.workArea)
    expect(state.opacity).toBe(1)
  })

  it('a short notched Mac uses the same fitted floor', () => {
    const { resizedAtOpacity1, state, calls, fitted } = openAndHug(SHORT_MAC, 325)
    expect(resizedAtOpacity1).toEqual([])
    expect(fitted.height).toBe(SHORT_MAC.workArea.height - 48)
    expect(state.bounds.y).toBe(SHORT_MAC.workArea.y)
    expectFittedMinimum(state, calls, fitted, SHORT_MAC.workArea)
  })

  it('a tall display keeps the 880×800 Settings open rect', () => {
    const { resizedAtOpacity1, state, calls } = openAndHug(DISPLAY, 325)
    expect(resizedAtOpacity1).toEqual([])
    expect(state.bounds).toEqual(settingsOpenRect(DISPLAY, 8))
    expect(state.minWidth).toBe(SETTINGS_WINDOW_MIN.width)
    expect(state.minHeight).toBe(SETTINGS_WINDOW_MIN.height)
    expect(calls).toContain(`setMinimumSize:${SETTINGS_WINDOW_MIN.width}x${SETTINGS_WINDOW_MIN.height}`)
  })

  it('a second open on a shorter display lowers the 880×800 floor', () => {
    const { w, state, calls } = mockWindow()
    state.minWidth = SETTINGS_WINDOW_MIN.width
    state.minHeight = SETTINGS_WINDOW_MIN.height
    const tall = fitSettingsSurface(settingsOpenRect(DISPLAY, 8), DISPLAY.workArea.height, BAR_MIN_HEIGHT)
    openOverlaySettingsSurface(w, tall, chromeFor(w, SETTINGS), DISPLAY.workArea.height)
    const fitted = fitSettingsSurface(
      settingsOpenRect(WINDOWS_RUNNER, 8),
      WINDOWS_RUNNER.workArea.height,
      BAR_MIN_HEIGHT
    )
    openOverlaySettingsSurface(w, fitted, chromeFor(w, SETTINGS), WINDOWS_RUNNER.workArea.height)
    const shortCall = `setMinimumSize:${SETTINGS_WINDOW_MIN.width}x${fitted.height}`
    const tallCall = `setMinimumSize:${SETTINGS_WINDOW_MIN.width}x${SETTINGS_WINDOW_MIN.height}`
    expect(state.bounds.height).toBe(fitted.height)
    expect(state.minHeight).toBe(fitted.height)
    expect(state.bounds.height).toBeLessThan(SETTINGS_WINDOW_MIN.height)
    expect(calls.lastIndexOf(shortCall)).toBeGreaterThan(calls.indexOf(tallCall))
    expect(calls.lastIndexOf(shortCall)).toBeLessThan(calls.lastIndexOf('setBounds'))
  })

  it('an unfitted 800 rect on a 720 px work area is capped before setBounds', () => {
    const { w, state, calls } = mockWindow()
    state.minWidth = SETTINGS_WINDOW_MIN.width
    state.minHeight = SETTINGS_WINDOW_MIN.height
    const open = settingsOpenRect(WINDOWS_RUNNER, 8)
    openOverlaySettingsSurface(w, open, chromeFor(w, SETTINGS), WINDOWS_RUNNER.workArea.height)
    expect(open.height).toBe(SETTINGS_WINDOW_MIN.height)
    expect(state.bounds.height).toBe(WINDOWS_RUNNER.workArea.height)
    expect(state.minHeight).toBe(WINDOWS_RUNNER.workArea.height)
    expect(state.bounds.height).toBeLessThan(SETTINGS_WINDOW_MIN.height)
    const minCall = calls.findIndex((call) => call.startsWith('setMinimumSize:'))
    expect(minCall).toBeGreaterThanOrEqual(0)
    expect(minCall).toBeLessThan(calls.indexOf('setBounds'))
  })

  it('a work area shorter than the 44 px floor still fits, and the minimum matches', () => {
    const tiny: DisplayMetrics = {
      ...WINDOWS_RUNNER,
      bounds: { ...WINDOWS_RUNNER.bounds, height: 80 },
      workArea: { x: 0, y: 0, width: 1024, height: 40 }
    }
    const { state, calls, fitted } = openAndHug(tiny, 325)
    expect(fitted.height).toBe(tiny.workArea.height)
    expect(fitted.height).toBeLessThan(BAR_MIN_HEIGHT)
    expectFittedMinimum(state, calls, fitted, tiny.workArea)
  })

  it('a headless setMinimumSize failure still applies the fitted bounds', () => {
    const open = settingsOpenRect(WINDOWS_RUNNER, 8)
    const wa = WINDOWS_RUNNER.workArea.height
    const fitted = fitSettingsSurface(open, wa, BAR_MIN_HEIGHT)
    const { w, calls, state } = mockWindow()
    let attempted = false
    w.setMinimumSize = () => {
      attempted = true
      throw new Error('headless')
    }
    expect(() => openOverlaySettingsSurface(w, fitted, chromeFor(w, SETTINGS), wa)).not.toThrow()
    expect(attempted).toBe(true)
    expect(calls).toContain('setBounds')
    expect(state.bounds.height).toBe(fitted.height)
    expect(state.bounds.height).toBeLessThan(SETTINGS_WINDOW_MIN.height)
  })

  it('a content height above 800 keeps that size and leaves the floor at 800', () => {
    const { w, state } = mockWindow()
    const tall = fitSettingsSurface(settingsOpenRect(DISPLAY, 8), DISPLAY.workArea.height, BAR_MIN_HEIGHT, 900)
    openOverlaySettingsSurface(w, tall, chromeFor(w, SETTINGS), DISPLAY.workArea.height)
    expect(tall.height).toBe(900)
    expect(state.bounds.height).toBe(900)
    expect(state.minHeight).toBe(SETTINGS_WINDOW_MIN.height)
    expect(state.minWidth).toBe(SETTINGS_WINDOW_MIN.width)
  })

  it('a non-finite requested height falls back to the work-area cap', () => {
    const { w, state } = mockWindow()
    state.minHeight = SETTINGS_WINDOW_MIN.height
    const open = settingsOpenRect(WINDOWS_RUNNER, 8)
    openOverlaySettingsSurface(
      w,
      { ...open, height: Number.NaN },
      chromeFor(w, SETTINGS),
      WINDOWS_RUNNER.workArea.height
    )
    expect(state.bounds.height).toBe(WINDOWS_RUNNER.workArea.height)
    expect(state.minHeight).toBe(WINDOWS_RUNNER.workArea.height)
    expect(Number.isFinite(state.bounds.height)).toBe(true)
  })
})
