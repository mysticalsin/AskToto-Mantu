import { settleOrbPosition, type Rect } from './geometry'

export interface OrbDragWindow {
  isDestroyed(): boolean
  getBounds(): Rect
  setBounds(bounds: Rect): void
}

/**
 * Drag lifecycle of the Circle rest. While the renderer drags, the orb may sit anywhere on the union of display
 * bounds (a stacked display's menu-bar strip included). The renderer's drag controller sends an explicit end
 * (the final windowMoveBy, on the same pipe after the last move); only then, or on a resize outside a drag, the
 * orb settles fully onto one display's work area. A long fallback covers a renderer that dies mid-drag.
 */
export function createOrbDrag(deps: {
  window: () => OrbDragWindow | null
  isMinimized: () => boolean
  workAreas: () => Rect[]
  pad: number
  onSettled: (bounds: Rect) => void
  fallbackMs?: number
}): { moved: () => void; end: () => void; resized: () => void } {
  let active = false
  let fallback: ReturnType<typeof setTimeout> | null = null
  const clear = (): void => {
    if (fallback) clearTimeout(fallback)
    fallback = null
  }
  const settle = (): void => {
    active = false
    clear()
    const w = deps.window()
    if (!w || w.isDestroyed() || !deps.isMinimized()) return
    const b = w.getBounds()
    const next = { ...b, ...settleOrbPosition(b, deps.pad, deps.workAreas()) }
    if (next.x === b.x && next.y === b.y) return
    w.setBounds(next)
    deps.onSettled(next)
  }
  return {
    moved: () => {
      active = true
      clear()
      fallback = setTimeout(settle, deps.fallbackMs ?? 2000)
      fallback.unref?.()
    },
    end: settle,
    resized: () => {
      if (!active) settle()
    }
  }
}
