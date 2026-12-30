/**
 * Remembers the user's dragged position for the minimized floating orb across
 * expand -> collapse cycles on single and multi-display setups (MET-006).
 *
 * When a user drags the 51px orb to the corner of Display 2 or 3, expanding to
 * the 880px bar clamps the bar's X inward so it stays inside the work area.
 * Without remembering the orb's dragged anchor, collapsing back to the orb
 * recenters on the shifted bar midpoint instead of returning to where the user
 * placed the orb.
 */
export interface WorkAreaRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface SavedOrbAnchor {
  readonly x: number
  readonly y: number
  readonly displayId: number
}

export interface OrbPositionMemory {
  /** Record the orb's top-left position after a user drag while minimized. */
  record(x: number, y: number, displayId: number): void
  /** Clear the saved orb position (e.g. when the expanded bar itself is dragged elsewhere). */
  clear(): void
  /** Inspect the saved anchor, if any. */
  peek(): SavedOrbAnchor | null
  /**
   * Resolve the target `{ x, y }` for collapsing back into the minimized orb,
   * clamped into the target display's `workArea`. Returns null if no orb anchor
   * was saved (or if the saved display is no longer connected).
   */
  restore(
    displays: ReadonlyArray<{ id: number; workArea: WorkAreaRect }>,
    orbWidth: number,
    orbHeight: number,
    edgeMargin: number
  ): { x: number; y: number; displayId: number } | null
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

export function createOrbPositionMemory(): OrbPositionMemory {
  let saved: SavedOrbAnchor | null = null

  return {
    record(x, y, displayId) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(displayId)) return
      saved = { x: Math.round(x), y: Math.round(y), displayId }
    },
    clear() {
      saved = null
    },
    peek() {
      return saved
    },
    restore(displays, orbWidth, orbHeight, edgeMargin) {
      if (!saved) return null
      const match = displays.find((d) => d.id === saved!.displayId)
      if (!match) return null
      const { workArea } = match
      const minX = workArea.x + edgeMargin
      const maxX = workArea.x + workArea.width - orbWidth - edgeMargin
      const minY = workArea.y + edgeMargin
      const maxY = workArea.y + workArea.height - orbHeight - edgeMargin
      return {
        x: clamp(saved.x, minX, maxX),
        y: clamp(saved.y, minY, maxY),
        displayId: match.id
      }
    }
  }
}

/**
 * Pure predicate for whether losing window focus should auto-park a revealed
 * top-center `'hide'` ("Menu bar" / auto-hide) or `'island'` (Pill) overlay (MET-005). Only Bar stays on screen.
 */
export function shouldParkHideLayoutOnBlur(state: {
  layout: string
  islandResting: boolean
  settingsOpen: boolean
  exclusiveStage: boolean
  listening: boolean
  minimized: boolean
}): boolean {
  return (
    (state.layout === 'hide' || state.layout === 'island') &&
    !state.islandResting &&
    !state.settingsOpen &&
    !state.exclusiveStage &&
    !state.listening &&
    !state.minimized
  )
}
