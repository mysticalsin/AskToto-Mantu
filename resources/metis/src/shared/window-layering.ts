/**
 * window-layering.ts — the layering and capture matrix for every native Métis window (R038, G47).
 *
 * One typed record answers, for each native window and each UI surface drawn in it: is it ever composited, does
 * "Hide from screen capture" (content protection) govern it, what always-on-top level it takes, and whether it can
 * appear in Métis's own screen context or in a screen share. The matrix is the policy; the contract test in
 * src/main/window-layering.contract.test.ts holds the real `new BrowserWindow` creation sites to it, so a window
 * added later cannot appear without a decision here.
 *
 * Policy: a window on screen follows the one `contentProtection` setting, unless its row says `always`.
 * That setting defaults OFF, so onboarding and the bar stay in a screen share until the user turns the eye
 * on. With it on, Métis's own UI is excluded from other apps' capture, from its own screen asks and from
 * screen recordings. With the setting OFF, a follows-setting window is capturable on purpose. Hidden worker
 * windows are never composited.
 */

import { assertDistinctScreenSaverLevels } from './right-edge-ownership'

export type NativeWindowId =
  | 'overlay'
  | 'intelligence'
  | 'permission-helper'
  | 'annotation'
  | 'import-decoder'
  | 'recap-pdf'
  | 'task-browser'
  | 'home'
  | 'connector-confirm'
  | 'coach'
  | 'dictation-hud'

/** `screen-saver` keeps the bar above full-screen apps; `floating` sits above System Settings, below system alerts. */
export type AlwaysOnTopLevel = 'screen-saver' | 'floating' | null

export interface NativeWindowPolicy {
  id: NativeWindowId
  /** Where the real BrowserWindow is constructed: module under src/main (no extension) and the variable it is assigned to. */
  site: { module: string; variable: string }
  /** True when the window is ever drawn on screen. False for hidden worker windows (`show: false`, never shown). */
  composited: boolean
  /**
   * `follows-setting`: setContentProtection(<the Hide from screen capture setting>). `always`: setContentProtection(true)
   * regardless of the setting (the annotation layer must never be in Métis's own captures, R038). `none-never-shown`: no decision needed.
   */
  contentProtection: 'follows-setting' | 'always' | 'none-never-shown'
  alwaysOnTop: AlwaysOnTopLevel
  /**
   * Z-order inside `alwaysOnTop`. Higher draws above. Null when the window is not always on top.
   * Screen-saver windows must not share a number: two windows at the same level are a tie (T1131-024).
   */
  relativeLevel: number | null
  /** With the setting ON can this window show in Métis's own captures or in a screen share or recording? */
  appearsInCaptureWhenProtected: false
  /** With the setting OFF (the user's explicit choice) it can. Never composited windows cannot at all. */
  appearsInCaptureWhenUnprotected: boolean
}

export const NATIVE_WINDOW_MATRIX: readonly NativeWindowPolicy[] = [
  {
    id: 'overlay',
    site: { module: 'index', variable: 'win' },
    composited: true,
    contentProtection: 'follows-setting',
    alwaysOnTop: 'screen-saver',
    relativeLevel: 0,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: true
  },
  {
    id: 'intelligence',
    site: { module: 'intelligence', variable: 'intelWin' },
    composited: true,
    contentProtection: 'follows-setting',
    alwaysOnTop: null,
    relativeLevel: null,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: true
  },
  {
    id: 'permission-helper',
    site: { module: 'windows/permission-helper-window', variable: 'win' },
    composited: true,
    contentProtection: 'follows-setting',
    alwaysOnTop: 'floating',
    relativeLevel: 0,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: true
  },
  {
    // G43: one transparent, click-through, non-focusable window per display that draws marks. Always excluded from capture.
    id: 'annotation',
    site: { module: 'windows/annotation-window', variable: 'win' },
    composited: true,
    contentProtection: 'always',
    alwaysOnTop: 'screen-saver',
    relativeLevel: 1,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: false
  },
  {
    // G41: the Métis-owned task browser window. A normal titled window (no always-on-top), hidden from capture by the setting.
    id: 'task-browser',
    site: { module: 'windows/task-browser-window', variable: 'win' },
    composited: true,
    contentProtection: 'follows-setting',
    alwaysOnTop: null,
    relativeLevel: null,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: true
  },
  {
    // G51: the Home window. A normal titled window (no always-on-top), hidden from capture by the setting.
    id: 'home',
    site: { module: 'windows/home-window', variable: 'win' },
    composited: true,
    contentProtection: 'follows-setting',
    alwaysOnTop: null,
    relativeLevel: null,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: true
  },
  {
    // G97: connector confirm sits above the coach (relativeLevel 3) and follows the capture setting.
    id: 'connector-confirm',
    site: { module: 'windows/connector-confirm-window', variable: 'win' },
    composited: true,
    contentProtection: 'follows-setting',
    alwaysOnTop: 'screen-saver',
    relativeLevel: 3,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: true
  },
  {
    // Always excluded from capture, even when Hide from screen capture is off. The dev hatch is the QA exception.
    id: 'coach',
    site: { module: 'windows/coach-window', variable: 'coachWin' },
    composited: true,
    contentProtection: 'always',
    alwaysOnTop: 'screen-saver',
    relativeLevel: 2,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: false
  },
  {
    // The standalone dictation and hold-to-talk indicator: transparent, click-through, never focusable, and also the
    // microphone's own context. Always excluded from capture, whatever the setting says.
    id: 'dictation-hud',
    site: { module: 'windows/dictation-hud-window', variable: 'created' },
    composited: true,
    contentProtection: 'always',
    alwaysOnTop: 'screen-saver',
    relativeLevel: 4,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: false
  },
  {
    id: 'import-decoder',
    site: { module: 'index', variable: 'decoderWin' },
    composited: false,
    contentProtection: 'none-never-shown',
    alwaysOnTop: null,
    relativeLevel: null,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: false
  },
  {
    id: 'recap-pdf',
    site: { module: 'index', variable: 'pdfWin' },
    composited: false,
    contentProtection: 'none-never-shown',
    alwaysOnTop: null,
    relativeLevel: null,
    appearsInCaptureWhenProtected: false,
    appearsInCaptureWhenUnprotected: false
  }
] as const

assertDistinctScreenSaverLevels(NATIVE_WINDOW_MATRIX)

export type UiSurfaceId =
  | 'overlay-bar'
  | 'right-edge-sidecar'
  | 'answer-panels'
  | 'command-confirm-card'
  | 'task-cards'
  | 'voice-pill'
  | 'screen-marks'
  | 'settings-and-onboarding'
  | 'review-and-history'
  | 'intelligence-dashboard'
  | 'permission-guide'
  | 'home-workspace'
  | 'connector-confirm-card'
  | 'coach-edge'

/**
 * Which native window draws each UI surface. Everything the user sees on the bar, the sidecar, the panels, the
 * confirm card, the task cards, the voice pill and screen marks is drawn inside the one overlay window, so it
 * inherits that window's protection and level. Screen marks are the exception: they are drawn in the
 * separate click-through annotation window (G43). The coach is the display's right-edge window and the sidecar
 * stays on the overlay; they do not share a screen-saver relativeLevel (T1108-013). A future window must be added
 * to NATIVE_WINDOW_MATRIX first, or the creation-site contract test fails.
 */
export const UI_SURFACE_HOST: Readonly<Record<UiSurfaceId, NativeWindowId>> = {
  'overlay-bar': 'overlay',
  'right-edge-sidecar': 'overlay',
  'answer-panels': 'overlay',
  'command-confirm-card': 'overlay',
  'task-cards': 'overlay',
  'voice-pill': 'overlay',
  'screen-marks': 'annotation',
  'settings-and-onboarding': 'overlay',
  'review-and-history': 'overlay',
  'intelligence-dashboard': 'intelligence',
  'permission-guide': 'permission-helper',
  'home-workspace': 'home',
  // G97: the connector confirm card is drawn only in its own window, never in the overlay script could reach.
  'connector-confirm-card': 'connector-confirm',
  'coach-edge': 'coach'
}

export function windowPolicy(id: NativeWindowId): NativeWindowPolicy {
  const found = NATIVE_WINDOW_MATRIX.find((w) => w.id === id)
  if (!found) throw new Error(`unknown native window: ${id}`)
  return found
}

/** The policy a UI surface inherits from the window that draws it. */
export function surfacePolicy(surface: UiSurfaceId): NativeWindowPolicy {
  return windowPolicy(UI_SURFACE_HOST[surface])
}
