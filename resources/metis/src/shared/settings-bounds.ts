/**
 * Full Settings surface. Opening Settings from tray, dock, hotkey, or IPC must use these
 * bounds, never Hide 8×2 or Island peek. Closing Settings re-parks Hide/Island via overlay-chrome.
 */

export const SETTINGS_WINDOW_MIN = { width: 880, height: 800 } as const

/** Totos-Mac live 1.8.3 Cmd+, / Bar Settings while Hide/Island (x=460 y=39 w=880 h=325). */
export const TONY_LIVE_SETTINGS_CRUSH = { x: 460, y: 39, width: 880, height: 325 } as const

/** Dark glass, not white and not solid black. Painted by the Settings sheet itself (`--settings-sheet-bg`); the
 *  frameless overlay window stays transparent while Settings is up, or the gutter and corners go black. */
export const SETTINGS_SURFACE_BACKGROUND = '#120022'

/** Transparent overlay rest. Hide park and Island peek stay see-through. */
export const OVERLAY_REST_BACKGROUND = '#00000000'

export const ONBOARDING_STAGE_BACKGROUND = '#05010A'

/** Leftover 880×133-class slab at workArea.y (~39 on a notch Mac). Fat hover trigger. */
export const FAT_HOVER_TRIGGER_MIN = { width: 800, height: 100 } as const
export const FAT_HOVER_TRIGGER_MAX_HEIGHT = 699

export function isCrushedSettingsBounds(win: { width: number; height: number }): boolean {
  return win.width < SETTINGS_WINDOW_MIN.width || win.height < SETTINGS_WINDOW_MIN.height
}

/** Hide 8×2 or Liquid-Morph Island ~226×38 (legacy 142×19). Settings must never keep these. */
export function isHideOrIslandParkSize(win: { width: number; height: number }): boolean {
  return (win.width <= 8 && win.height <= 8) || (win.width <= 240 && win.height <= 42)
}

export function settingsOpenRejectsPark(win: { width: number; height: number }): boolean {
  return isHideOrIslandParkSize(win) || isCrushedSettingsBounds(win)
}

/** Renderer hug height while Settings is open. Never 880×325 (Tony live Cmd+,). */
export function settingsContentHeight(reported: number): number {
  if (!Number.isFinite(reported)) return SETTINGS_WINDOW_MIN.height
  return Math.max(SETTINGS_WINDOW_MIN.height, Math.round(reported))
}

/**
 * 880-wide leftover at the menu-bar / workArea row (Tony: Y=39, 880×133).
 * Mid-flow 880×816 cards are a different bug (`isForbiddenMidFlowCard`).
 */
export function isFatHoverTrigger(
  win: { width: number; height: number; y: number },
  workAreaY: number
): boolean {
  return (
    win.width >= FAT_HOVER_TRIGGER_MIN.width &&
    win.height >= FAT_HOVER_TRIGGER_MIN.height &&
    win.height <= FAT_HOVER_TRIGGER_MAX_HEIGHT &&
    Math.abs(win.y - workAreaY) <= 4
  )
}

export function isForbiddenFlashBackground(color: string): boolean {
  const n = color.trim().toLowerCase()
  return n === '#ffffff' || n === '#fff' || n === '#000000' || n === '#000'
}

function positiveLength(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * Settings / Bar width clamped to narrow scaled work areas. Preserves 880 whenever
 * workAreaWidth >= 896 (or when omitted / non-finite).
 */
export function settingsSurfaceWidth(workAreaWidth?: number): number {
  const area = positiveLength(workAreaWidth, SETTINGS_WINDOW_MIN.width + 16)
  return Math.min(SETTINGS_WINDOW_MIN.width, Math.max(320, Math.round(area) - 16))
}

/**
 * Floor Electron will allow for Settings. 880×800 when that fits in the work area.
 * A shorter fitted height is the floor on a short display, and it is never taller than
 * the work area, so setBounds can shrink. Missing or non-finite input keeps the 800
 * floor, then caps it to a real work-area height when one was supplied.
 */
export function settingsSurfaceMinSize(
  fittedHeight?: number,
  workAreaHeight?: number,
  fittedWidth?: number
): { width: number; height: number } {
  const preferredW = SETTINGS_WINDOW_MIN.width
  const width = fittedWidth == null ? preferredW : Math.min(preferredW, positiveLength(fittedWidth, preferredW))
  const preferred = SETTINGS_WINDOW_MIN.height
  if (fittedHeight == null && workAreaHeight == null) return { width, height: preferred }
  const fitted = positiveLength(fittedHeight, preferred)
  const area = positiveLength(workAreaHeight, fitted)
  return { width, height: Math.min(fitted, area, preferred) }
}

/** Visible Settings height. Taller than the floor when content exceeds 800 and the work area can hold it. */
export function settingsOpenedHeight(requested: number, minimum: number, workAreaHeight: number): number {
  const ask = positiveLength(requested, minimum)
  const area = positiveLength(workAreaHeight, ask)
  return Math.min(Math.max(ask, minimum), area)
}
