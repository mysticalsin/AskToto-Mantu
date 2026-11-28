import { CIRCLE_REST_HOST_PX, CIRCLE_REST_SHADOW_PAD_PX } from './overlay-orb'
import { migrateOverlayPlacement, type OverlayPlacement } from './overlay-placement'
import { SETTINGS_SURFACE_BACKGROUND, SETTINGS_WINDOW_MIN } from './settings-bounds'

/**
 * Overlay chrome modes (hide / island / bar). Shared so Settings, the renderer rest surface,
 * and main geometry all read one enum. Default is hide-until-hover (fresh install).
 */

/** Persisted chrome vocabulary; placement-specific filtering lives in overlay-presentation. */
export const OVERLAY_LAYOUTS = ['hide', 'island', 'bar'] as const
export type OverlayLayout = (typeof OVERLAY_LAYOUTS)[number]

export const DEFAULT_OVERLAY_LAYOUT: OverlayLayout = 'hide'

export const OVERLAY_LAYOUT_COPY: Record<OverlayLayout, { title: string; desc: string }> = {
  hide: {
    title: 'Hide',
    desc: 'Hidden until you move to the top.'
  },
  island: {
    title: 'Island',
    desc: 'A small island stays visible. Hover opens it.'
  },
  bar: {
    title: 'Bar',
    desc: 'The bar stays on screen.'
  }
}

/** Keep above other windows. With no meeting audio it does not use a call as the example. */
export function keepOnTopDesc(noAudio: boolean | null): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  const off = 'Off: an ordinary window you can minimize from the taskbar.'
  if (noAudio) return `On: Métis floats over every app. ${off}`
  return `On: Métis floats over every app, like a copilot during calls. ${off}`
}

/** Always keep answers open. The sentence follows the switch. */
export function keepAnswersOpenDesc(on: boolean): string {
  if (!on) return 'Off. An answer rests when the pointer moves away. Escape still closes it.'
  return 'An answer stays on screen when the pointer moves away, instead of resting. Escape still closes it.'
}

/** Settings copy for the selected placement: right-edge chrome is summoned from the right edge, never the top. */
export function overlayLayoutCopy(placement: OverlayPlacement): Record<OverlayLayout, { title: string; desc: string }> {
  if (placement !== 'right-edge') return OVERLAY_LAYOUT_COPY
  return {
    ...OVERLAY_LAYOUT_COPY,
    hide: { title: 'Hide', desc: 'Hidden until you move to the right edge.' },
    island: { title: 'Island', desc: 'A slim rail stays at the right edge. Hover opens it.' }
  }
}

/**
 * Main re-lays out and parks the native window as soon as the overlay layout or placement changes. The
 * page renders the matching surface only from its own settings copy, so main must tell it about every
 * such change, including a write the page did not make itself; otherwise a right-edge window shows the
 * top-center page (no dock, no rail) and a hover reveal opens an empty window.
 */
export function overlaySurfaceSettingsChanged(
  before: { overlayLayout?: unknown; overlayPlacement?: unknown },
  after: { overlayLayout?: unknown; overlayPlacement?: unknown }
): boolean {
  return before.overlayLayout !== after.overlayLayout || before.overlayPlacement !== after.overlayPlacement
}

export function isOverlayLayout(v: unknown): v is OverlayLayout {
  return v === 'hide' || v === 'island' || v === 'bar'
}

export function parseOverlayLayout(v: unknown): OverlayLayout {
  return isOverlayLayout(v) ? v : DEFAULT_OVERLAY_LAYOUT
}

/** Hide and island rest collapsed and reveal on hover. Bar does not. */
export function overlayUsesHover(layout: OverlayLayout): boolean {
  return layout === 'hide' || layout === 'island'
}

export function overlayRestsHidden(layout: OverlayLayout): boolean {
  return layout === 'hide'
}

/** Hide and island park at the display top (`bounds.y`) so island hover hits. Bar uses workArea + margin. */
export function overlayUsesSafeTop(layout: OverlayLayout): boolean {
  return layout === 'hide' || layout === 'island'
}

export function autoHideOverlayForLayout(layout: OverlayLayout): boolean {
  return overlayUsesHover(layout)
}

/** Minimize-to-circle is Bar only. Hide and Island ignore minimize. */
export function overlayAllowsMinimize(layout: OverlayLayout): boolean {
  return layout === 'bar'
}

/**
 * The sentient circle exists only as Bar chrome.
 * Hide idle and Island never show it — even if a leftover minimized flag is true.
 */
export function overlayShowsBarOrb(layout: OverlayLayout, minimized: boolean): boolean {
  return layout === 'bar' && minimized
}

/** Bar idle docks the circle on the full bar. Hide/Island never. */
export function overlayDocksBarCircle(layout: OverlayLayout): boolean {
  return layout === 'bar'
}

/**
 * Closing Settings (or leaving any non-idle surface) onto Hide/Island must park
 * immediately. A leftover full bar or Settings-tall window is a fat hover trigger
 * and reveals Métis when Tony hits Teams mute / camera / share.
 */
export function shouldForceParkOnBecameIdle(input: { becameIdle: boolean; usesHover: boolean }): boolean {
  return input.becameIdle && input.usesHover
}

/**
 * The page opened a full surface (History, Review, Settings, a capture) while Hide/Island sat parked as the 8x2
 * hairline, with the pointer nowhere near it: a hotkey, the tray, a link. main ignores a parked hide window's
 * resizes, so the surface stayed 8x2. Reveal it. A pointer reveal has already opened the window, so skip that.
 */
export function shouldRevealParkedOnLeftIdle(input: {
  wasIdle: boolean
  usesHover: boolean
  surfaceRevealed: boolean
}): boolean {
  return input.wasIdle && input.usesHover && !input.surfaceRevealed
}

/**
 * Hide/Island stay hover-idle on the answer surface and on the live meeting
 * (copilot) surface, with a live answer or listening chrome (Tony 2026-09-06), so
 * a meeting can still be hidden and parks on leave. A leftover Circle minimized
 * flag must not block park — Hide never rests as Expand Métis. Settings /
 * History / Review / capture stay fully shown.
 */
export function overlayHoverIdle(input: {
  usesHover: boolean
  minimized: boolean
  onboardingDone: boolean
  view: string
  capturing: boolean
}): boolean {
  return (
    input.usesHover && input.onboardingDone && (input.view === 'answer' || input.view === 'copilot') && !input.capturing
  )
}

/** Toasts and typed input force the bar open. Listening and a standing answer do not. */
export function overlayHoverForced(input: { updateReady: boolean; toast: boolean; typedInput: boolean }): boolean {
  return input.updateReady || input.toast || input.typedInput
}

/**
 * Hug-width is the minimized pill or a parked island peek.
 * Revealed Hide/Island must stay the full Ask bar (880). Ultron f12003d:
 * OverlayPeek hug + 120 floor + BAR_MIN_HEIGHT 44 opened 120×44 Show Métis.
 */
export function overlayAllowsHugWidth(input: {
  minimized: boolean
  islandResting: boolean
  restWidth: number
  nextWidth: number
}): boolean {
  if (input.minimized) return true
  return input.islandResting && input.nextWidth <= input.restWidth + 24
}

/** Legacy hug floor for toasts / non-circle. Circle rest must not use this. */
export const WINDOW_RESIZE_HUG_FLOOR_PX = 120

/** 41 orb + pad when Circle/Jarvis rest is showing. Else the 120 toast floor. */
export function overlayHugWidthFloor(circleRest: boolean): number {
  return circleRest ? CIRCLE_REST_HOST_PX + CIRCLE_REST_SHADOW_PAD_PX : WINDOW_RESIZE_HUG_FLOOR_PX
}

/**
 * IPC.windowResize hug. A 41 Circle used to become Math.max(120, 41+10) = 120.
 * Circle rest hugs to 41+pad. Hide/Island still use the 120 floor when they hug.
 */
export function overlayHugNextWidth(input: { reportedWidth: number; maxWidth: number; circleRest: boolean }): number {
  const pad = CIRCLE_REST_SHADOW_PAD_PX
  const floor = overlayHugWidthFloor(input.circleRest)
  return Math.max(floor, Math.min(Math.ceil(input.reportedWidth) + pad, input.maxWidth))
}

/** Classic Bar idle hug. Settings is 800+. A leftover 800 slab under the bar is the ghost panel. */
export const BAR_IDLE_HEIGHT_PX = 84

/** Idle Ask + Settings chrome. Peek 2px / hug 44 / Ultron 880×44 must not win after reveal. */
export const ASK_REVEAL_MIN_HEIGHT_PX = 120

/** Settings / exclusive-stage heights. Never remember these as the Bar hug. */
export function isSettingsTallHeight(height: number): boolean {
  return Number.isFinite(height) && height >= SETTINGS_WINDOW_MIN.height
}

/**
 * lastBarHeight must stay a bar / answer hug, not Settings 800+ or the 816 onboarding card.
 * A long Review can grow again via useAutoResize after Settings closes.
 */
export function rememberBarContentHeight(height: number, fallback = BAR_IDLE_HEIGHT_PX): number {
  if (!Number.isFinite(height) || height <= 0) return fallback
  if (isSettingsTallHeight(height)) return fallback
  return Math.round(height)
}

/**
 * Settings chrome mounts only while Settings is the view and the Circle pill is not up.
 * Circle rest / Circle click must leave Settings so a 800+ sheet cannot sit under the bar.
 */
export function overlayShowsSettingsSheet(view: string, minimized = false): boolean {
  return view === 'settings' && !minimized
}

/**
 * Dock / activate opens Settings only for Bar. Hide and Island launch parked.
 * Fresh userdata must boot 8×2, not 880×1017 Settings.
 */
export function overlayActivateOpensSettings(layout: string): boolean {
  return layout === 'bar'
}

/**
 * Top-edge Ask height. Never Math.max with a leftover Settings 800+ slab.
 * Ultron: 880×1017 + Expand Métis while Hide should have been 880×120.
 */
export function askRevealHeight(input: { currentHeight: number; lastBarHeight: number; minReveal?: number }): number {
  const min = input.minReveal ?? ASK_REVEAL_MIN_HEIGHT_PX
  const last = rememberBarContentHeight(input.lastBarHeight, min)
  const current = rememberBarContentHeight(input.currentHeight, min)
  return Math.max(min, last, current)
}

/** Ultron CDP: 880×1017, buttons=[Expand Métis], hasAsk=false. Not Hide park. Not Ask reveal. */
export function isSettingsSlabInsteadOfAsk(input: {
  width: number
  height: number
  hasAsk: boolean
  buttons?: readonly string[]
}): boolean {
  const onlyExpand = !!input.buttons && input.buttons.length > 0 && input.buttons.every((b) => b === 'Expand Métis')
  if (isFullAskReveal({ width: input.width, height: input.height, hasAsk: input.hasAsk })) {
    return false
  }
  return input.width >= 800 && (isSettingsTallHeight(input.height) || onlyExpand)
}

/**
 * Tony live FAIL: Overlay=Bar, Settings closed, gray Settings-like slab under the bar
 * (window still settings-tall and/or SETTINGS_SURFACE_BACKGROUND leftover; the window itself is never filled
 * with it any more, so a window fill of that colour is always a leftover).
 */
export function isBarIdleGhostPanel(input: {
  layout: string
  settingsSurfaceOpen: boolean
  width: number
  height: number
  background?: string
  minimized?: boolean
}): boolean {
  if (input.layout !== 'bar' || input.settingsSurfaceOpen) return false
  if (input.background === SETTINGS_SURFACE_BACKGROUND) return true
  return isSettingsTallHeight(input.height)
}

/** Ultron 2026-09-06: top-edge hover opened this stub instead of the 880 Ask bar. */
export function isShowMetisHugStub(win: { width: number; height: number }): boolean {
  return win.width === 120 && win.height === 44
}

/**
 * After hug-width is blocked, OverlayPeek can still report 2–20px. clampHeight
 * then floors to BAR_MIN_HEIGHT 44 → 880×44 Show Métis. Force restore.
 */
export function isIncompleteAskReveal(win: { width: number; height: number }): boolean {
  if (isShowMetisHugStub(win)) return true
  return win.width >= 800 && win.height > 0 && win.height <= 44
}

/** Revealed Hide/Island keeps at least the idle Ask bar. Park, Bar idle, and the mini-pill stay exact. */
export function overlayRevealedContentHeight(input: {
  islandResting: boolean
  minimized: boolean
  settingsOpen: boolean
  reportedHeight: number
  minBarHeight?: number
  usesHover?: boolean
}): number {
  const floor = input.minBarHeight ?? ASK_REVEAL_MIN_HEIGHT_PX
  if (input.islandResting || input.minimized || input.settingsOpen) return input.reportedHeight
  if (input.usesHover === false) return input.reportedHeight
  return Math.max(input.reportedHeight, floor)
}

/**
 * Ultron CDP after top-edge dwell. FAIL: widened Show Métis stub, no Ask field.
 * PASS: Ask chrome (hasAsk) at full bar width and taller than the 44px peek.
 */
export function isShowMetisOnlyStub(input: {
  width: number
  height: number
  hasAsk: boolean
  buttons: readonly string[]
}): boolean {
  if (input.hasAsk) return false
  const onlyShowMetis =
    input.buttons.length > 0 &&
    // G52: the Island peek's label is a sentence that starts "Show Métis." and adds read-only status.
    input.buttons.every((b) => b === 'Show Métis' || b.startsWith('Show Métis.'))
  if (onlyShowMetis && input.height <= 44) return true
  return isIncompleteAskReveal(input)
}

export function isFullAskReveal(input: { width: number; height: number; hasAsk: boolean }): boolean {
  return input.hasAsk && input.width >= 800 && input.height > 44 && input.height >= ASK_REVEAL_MIN_HEIGHT_PX
}

/**
 * Map a sparse on-disk user layer onto a layout.
 * - Already has overlayLayout → keep it (Settings switch, no reinstall).
 * - Legacy autoHideOverlay false → bar.
 * - Legacy autoHideOverlay true → island (the always-visible peek they already have).
 * - Neither → undefined so DEFAULT_OVERLAY_LAYOUT (hide) applies on a fresh install.
 */
export function migrateOverlayLayout(raw: Record<string, unknown>): OverlayLayout | undefined {
  if (isOverlayLayout(raw.overlayLayout)) return raw.overlayLayout
  if (raw.autoHideOverlay === false) return 'bar'
  if (raw.autoHideOverlay === true) return 'island'
  return undefined
}

/** Read-time overlay migrations for one settings layer (user or managed); writes the results into `raw`. */
export function applyOverlayMigrations(raw: Record<string, unknown>): void {
  const overlayLayout = migrateOverlayLayout(raw)
  if (overlayLayout) raw.overlayLayout = overlayLayout
  const overlayPlacement = migrateOverlayPlacement(raw)
  if (overlayPlacement) raw.overlayPlacement = overlayPlacement
}
