/**
 * One native window owns a given right-edge host map (T1108-013).
 *
 * Head draws the coach on its own window and the sidecar on the overlay. Those two
 * windows must not share a screen-saver relativeLevel, or their z-order is a tie
 * (T1131-024). The open rect keeps the shared margin and the stored anchor: it does
 * not strip the margin flush, and it does not invent a second default.
 */
import { anchorY, legacyDrawerRect, restRect, type Rect } from './right-edge-geometry'

export const RIGHT_EDGE_SURFACE_IDS = ['right-edge-sidecar', 'coach-edge'] as const

export type RightEdgeSurfaceId = (typeof RIGHT_EDGE_SURFACE_IDS)[number]

/** The windows that currently claim a right-edge surface. Exactly one host is legal. */
export function rightEdgeOwnerHost(host: { readonly [key: string]: string }): string {
  const owners = [
    ...new Set(
      RIGHT_EDGE_SURFACE_IDS.flatMap((id) => (Object.prototype.hasOwnProperty.call(host, id) ? [host[id]] : []))
    )
  ]
  if (owners.length !== 1) {
    throw new Error(`dual right-edge ownership: ${owners.join(' + ') || 'none'}`)
  }
  return owners[0]
}

export interface ScreenSaverLevelRow {
  id: string
  alwaysOnTop: 'screen-saver' | 'floating' | null
  relativeLevel: number | null
}

/**
 * Screen-saver windows share one Electron level. A missing or repeated relativeLevel is a z-order tie.
 * Floating windows are a different level and are not part of this stack.
 */
export function assertDistinctScreenSaverLevels(rows: readonly ScreenSaverLevelRow[]): void {
  const levels: number[] = []
  for (const row of rows) {
    if (row.alwaysOnTop !== 'screen-saver') continue
    if (row.relativeLevel === null) throw new Error(`${row.id} is screen-saver without a relativeLevel`)
    levels.push(row.relativeLevel)
  }
  if (new Set(levels).size !== levels.length) throw new Error('screen-saver relativeLevel collision')
}

/**
 * The one right-edge rect. Open keeps the 12px margin of the sidecar drawer. Shut is the flush
 * hover handle. `anchorFraction` is the stored anchor; omitted means the shared default, not 0.2.
 */
export function exclusiveRightEdgeRect(workArea: Rect, open: boolean, anchorFraction?: number): Rect {
  const anchor = anchorY(workArea, anchorFraction)
  if (!open) return restRect('handle', workArea, anchor)
  return legacyDrawerRect(workArea, anchor)
}
