import type { OverlayLayout } from '@shared/overlay-chrome'

export interface OverlayHiddenWindow {
  isVisible?: () => boolean
  isDestroyed?: () => boolean
}

export interface AppHiddenAtRestInput {
  windows: readonly OverlayHiddenWindow[]
  overlay: OverlayHiddenWindow | null
  islandResting: boolean
  layout: OverlayLayout
  listening: boolean
}

/**
 * True when Métis is hidden at rest: either every BrowserWindow is invisible, or the only visible window
 * is the overlay parked as an invisible hairline in `'hide'` layout while no meeting is listening.
 */
export function isAppHiddenAtRest(input: AppHiddenAtRestInput): boolean {
  if (input.windows.length === 0) return false
  if (input.windows.every((win) => win.isVisible?.() === false)) return true
  if (input.listening || !input.islandResting || input.layout !== 'hide' || !input.overlay) return false
  return input.windows.every((win) => win === input.overlay || win.isVisible?.() === false)
}

export function createAppHiddenAtRestCheck<W extends OverlayHiddenWindow>(deps: {
  getWindows: () => readonly OverlayHiddenWindow[]
  getOverlay: () => W | null
  islandResting: () => boolean
  layout: (overlay: W | null) => OverlayLayout
  listening: () => boolean
}): () => boolean {
  return () => {
    const raw = deps.getOverlay()
    const overlay = raw && !raw.isDestroyed?.() ? raw : null
    return isAppHiddenAtRest({
      windows: deps.getWindows(),
      overlay,
      islandResting: deps.islandResting(),
      layout: deps.layout(overlay),
      listening: deps.listening()
    })
  }
}

export function screenPreprocessRuntime<
  R extends {
    baseURL: () => string
    sessionKey: () => string
    markActivity: () => void
    beginStream: () => void
    endStream: () => void
    activeStreams: () => number
  }
>(rt: R) {
  return {
    baseURL: () => rt.baseURL(),
    sessionKey: () => rt.sessionKey(),
    markActivity: () => rt.markActivity(),
    beginStream: () => rt.beginStream(),
    endStream: () => rt.endStream(),
    activeStreams: () => rt.activeStreams()
  }
}

/** Projects only the two fields screen-preprocess watches so unrelated settings writes never clear backoff (M2-0429). */
export function screenPreprocessSettings<
  S extends { backgroundScreenContext: boolean; localLlm: { enabled: boolean; modelId: string } }
>(read: () => S): () => { backgroundScreenContext: boolean; localLlm: { enabled: boolean; modelId: string } } {
  return () => {
    const s = read()
    return { backgroundScreenContext: s.backgroundScreenContext, localLlm: s.localLlm }
  }
}

/** Runs every tick while visible, and 1 in `everyWhenHidden` ticks while hidden at rest. */
export function createHiddenThrottle(isHidden: () => boolean, everyWhenHidden: number): () => boolean {
  const step = Number.isFinite(everyWhenHidden) ? Math.max(1, Math.floor(everyWhenHidden)) : 1
  let skipped = 0
  return () => {
    if (!isHidden()) {
      skipped = 0
      return true
    }
    skipped += 1
    if (skipped < step) return false
    skipped = 0
    return true
  }
}
