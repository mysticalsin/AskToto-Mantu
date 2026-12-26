import type { Rect } from './geometry'
import { ORB_PAD_PX, settleOrbPosition } from './orb-placement'

/** The webContents events that mean a renderer can no longer send its own drag end. */
export interface RendererEvents {
  on(event: 'render-process-gone' | 'unresponsive', listener: () => void): unknown
}

export interface OrbDragWindow {
  isDestroyed(): boolean
  getBounds(): Rect
  setBounds(bounds: Rect, animate?: boolean): void
}

/**
 * Drag lifecycle of the Circle rest. While the renderer drags, the orb may sit anywhere on the union of display
 * bounds (a stacked display's menu-bar strip included). The renderer's drag controller sends an explicit end
 * (the final windowMoveBy, on the same pipe after the last move); only then, or on a resize outside a drag, the
 * orb settles fully onto one display's work area. No timer runs during a live drag: a renderer that dies or
 * wedges mid-drag is covered by `end()` on 'render-process-gone' / 'unresponsive' and on the next non-drag
 * window change. `enabled` is the Circle style on a minimized Bar; any other style keeps its edge behaviour.
 */
export function createOrbDrag(deps: {
  window: () => OrbDragWindow | null
  enabled: () => boolean
  workAreas: () => Rect[]
  pad?: number
  onMoved?: () => void
  onSettled: (bounds: Rect) => void
}): {
  moved: () => void
  end: () => void
  resized: () => void
  enabled: () => boolean
  isActive: () => boolean
  endOnRendererLoss: (wc: RendererEvents, live?: () => boolean) => void
} {
  let active = false
  const settle = (): void => {
    active = false
    const w = deps.window()
    if (!w || w.isDestroyed() || !deps.enabled()) return
    const b = w.getBounds()
    const next = { ...b, ...settleOrbPosition(b, deps.pad ?? ORB_PAD_PX, deps.workAreas()) }
    if (next.x === b.x && next.y === b.y) return
    w.setBounds(next, false)
    deps.onSettled(next)
  }
  return {
    moved: () => {
      active = true
      deps.onMoved?.()
    },
    end: settle,
    resized: () => {
      if (!active) settle()
    },
    enabled: deps.enabled,
    isActive: () => active,
    // `live` says whether the window that owns `wc` is still the current one: a retired window's late
    // event must not settle the new window's orb.
    endOnRendererLoss: (wc, live = () => true) => {
      const onLoss = (): void => {
        if (live()) settle()
      }
      wc.on('render-process-gone', onLoss)
      wc.on('unresponsive', onLoss)
    }
  }
}
