/**
 * Live menu bar activity glyph controller (R6).
 *
 * Drives a throttled, zero-flicker activity indicator for the macOS menu bar status item during active dictation
 * or meeting capture without churning `NSStatusBarButton.image` and without breaking the Windows tray.
 *
 * Pure event-driven state machine (zero background timers, so FF-14 stays clean and idle CPU is strictly 0%):
 * callers advance frames only when audio levels or state transitions arrive, gated by a minimum frame interval
 * and deduped by frame key so identical frames never re-allocate or re-assign the native tray image.
 */

export type MenuBarActivityState = 'idle' | 'listening' | 'processing' | 'meeting' | 'error'

export type MenuBarGlyphFrameKey =
  | 'idle'
  | 'wave-0'
  | 'wave-1'
  | 'wave-2'
  | 'wave-3'
  | 'processing-0'
  | 'processing-1'
  | 'reduced-active'
  | 'error'

export interface MenuBarGlyphRenderUpdate {
  readonly state: MenuBarActivityState
  readonly frameKey: MenuBarGlyphFrameKey
  readonly title: string
  readonly tooltip: string
  /** True on macOS when the status item should show a template activity glyph; false on Windows to preserve tray stability. */
  readonly useTemplateGlyph: boolean
}

export interface MenuBarActivityTarget {
  /** Called ONLY when the rendered key/title/tooltip actually changes (zero image churn). */
  apply(update: MenuBarGlyphRenderUpdate): void
}

export interface MenuBarActivityOptions {
  readonly platform?: NodeJS.Platform
  readonly enabled?: boolean
  readonly reducedMotion?: boolean
  /** Minimum interval between animated frame switches in ms (prevents status-bar churn). */
  readonly minFrameIntervalMs?: number
  readonly now?: () => number
  readonly target?: MenuBarActivityTarget
}

export interface MenuBarActivitySnapshot {
  readonly enabled: boolean
  readonly reducedMotion: boolean
  readonly state: MenuBarActivityState
  readonly frameKey: MenuBarGlyphFrameKey
  readonly applyCount: number
}

export interface MenuBarActivityController {
  setEnabled(enabled: boolean): void
  setReducedMotion(reduced: boolean): void
  setState(state: MenuBarActivityState): void
  /** Feed a normalized 0..1 audio RMS level; advances animated frame only past the throttle interval. */
  pushLevel(level: number): void
  reset(): void
  snapshot(): MenuBarActivitySnapshot
}

export const DEFAULT_MIN_FRAME_INTERVAL_MS = 140

const ACTIVE_WAVE_FRAMES: readonly MenuBarGlyphFrameKey[] = ['wave-1', 'wave-2', 'wave-3']
const PROCESSING_FRAMES: readonly MenuBarGlyphFrameKey[] = ['processing-0', 'processing-1']

/** Crisp 18x18 monochrome template SVG strings for macOS menu bar (alpha-masked, adapts to Light/Dark menu bar). */
export function menuBarTemplateSvg(frameKey: MenuBarGlyphFrameKey): string {
  const heights: Record<MenuBarGlyphFrameKey, readonly [number, number, number]> = {
    idle: [4, 6, 4],
    'wave-0': [4, 10, 4],
    'wave-1': [8, 14, 6],
    'wave-2': [12, 8, 12],
    'wave-3': [6, 14, 9],
    'processing-0': [6, 6, 10],
    'processing-1': [10, 6, 6],
    'reduced-active': [8, 12, 8],
    error: [12, 4, 12]
  }
  const [h0, h1, h2] = heights[frameKey]
  const bar = (x: number, h: number): string =>
    `<rect x="${x}" y="${Math.round((18 - h) / 2)}" width="2.4" height="${h}" rx="1.2" fill="black"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">${bar(3, h0)}${bar(7.8, h1)}${bar(12.6, h2)}</svg>`
}

function tooltipForState(state: MenuBarActivityState): string {
  switch (state) {
    case 'listening':
      return 'Métis: Listening'
    case 'processing':
      return 'Métis: Writing it down'
    case 'meeting':
      return 'Métis: Recording meeting'
    case 'error':
      return 'Métis: Attention needed'
    case 'idle':
    default:
      return 'Métis'
  }
}

function titleForState(state: MenuBarActivityState, useTemplateGlyph: boolean): string {
  if (!useTemplateGlyph) return ''
  if (state === 'listening' || state === 'meeting') return ''
  return ''
}

export function createMenuBarActivityController(opts: MenuBarActivityOptions = {}): MenuBarActivityController {
  const platform = opts.platform ?? process.platform
  const minInterval = Math.max(50, opts.minFrameIntervalMs ?? DEFAULT_MIN_FRAME_INTERVAL_MS)
  const now = opts.now ?? Date.now
  const isMac = platform === 'darwin'

  let enabled = opts.enabled ?? true
  let reducedMotion = opts.reducedMotion ?? false
  let state: MenuBarActivityState = 'idle'
  let frameKey: MenuBarGlyphFrameKey = 'idle'
  let stepIndex = 0
  let lastFrameAt = Number.NEGATIVE_INFINITY
  let lastAppliedSig = ''
  let applyCount = 0

  const emit = (force = false): void => {
    const useTemplateGlyph = isMac && enabled && state !== 'idle'
    const effectiveKey: MenuBarGlyphFrameKey = !enabled || state === 'idle' ? 'idle' : frameKey
    const title = titleForState(state, useTemplateGlyph)
    const tooltip = tooltipForState(enabled ? state : 'idle')
    const sig = `${state}|${effectiveKey}|${title}|${tooltip}|${useTemplateGlyph ? '1' : '0'}`
    if (!force && sig === lastAppliedSig) return
    lastAppliedSig = sig
    applyCount += 1
    opts.target?.apply({
      state: enabled ? state : 'idle',
      frameKey: effectiveKey,
      title,
      tooltip,
      useTemplateGlyph
    })
  }

  const pickFrameForState = (nextState: MenuBarActivityState, level = 0): MenuBarGlyphFrameKey => {
    if (!enabled || nextState === 'idle') return 'idle'
    if (nextState === 'error') return 'error'
    if (reducedMotion || !isMac) return 'reduced-active'
    if (nextState === 'processing') {
      return PROCESSING_FRAMES[stepIndex % PROCESSING_FRAMES.length]!
    }
    const clamped = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0))
    if (clamped < 0.12) return 'wave-0'
    const baseIdx = Math.min(ACTIVE_WAVE_FRAMES.length - 1, Math.floor(clamped * ACTIVE_WAVE_FRAMES.length))
    return ACTIVE_WAVE_FRAMES[(baseIdx + stepIndex) % ACTIVE_WAVE_FRAMES.length]!
  }

  return {
    setEnabled(next) {
      if (enabled === next) return
      enabled = next
      frameKey = pickFrameForState(state)
      emit()
    },

    setReducedMotion(next) {
      if (reducedMotion === next) return
      reducedMotion = next
      frameKey = pickFrameForState(state)
      emit()
    },

    setState(next) {
      if (state === next) return
      state = next
      stepIndex = 0
      lastFrameAt = now()
      frameKey = pickFrameForState(state)
      emit()
    },

    pushLevel(level) {
      if (!enabled || (state !== 'listening' && state !== 'meeting' && state !== 'processing')) return
      if (reducedMotion || !isMac) return
      const current = now()
      if (current - lastFrameAt < minInterval) return
      lastFrameAt = current
      stepIndex = (stepIndex + 1) % 8
      const nextKey = pickFrameForState(state, level)
      if (nextKey === frameKey) return
      frameKey = nextKey
      emit()
    },

    reset() {
      state = 'idle'
      frameKey = 'idle'
      stepIndex = 0
      lastFrameAt = Number.NEGATIVE_INFINITY
      emit()
    },

    snapshot() {
      return {
        enabled,
        reducedMotion,
        state,
        frameKey,
        applyCount
      }
    }
  }
}
