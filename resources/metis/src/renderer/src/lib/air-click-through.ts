import { useEffect, type RefObject } from 'react'
import { isWindows } from './keys'

/**
 * Windows: clicks in the transparent air around the widget pass through to the app underneath (owner report
 * 2026-11-18: pressing there grabbed the window). The air is the overlay root itself (its stealth-glow padding) and the
 * page around it; anything painted inside the root is the widget. Main decides the window-level ignore (see
 * main/windows/overlay-pointer.ts) and forwards mouse moves while ignoring, so this keeps seeing the pointer.
 */
export function isOverlayAir(target: unknown, root: unknown, page: readonly unknown[]): boolean {
  return target != null && (target === root || page.includes(target))
}

/** Report air/widget transitions of the hovering pointer (no button held) to main. */
export function useAirClickThrough(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const report = window.toto?.setOverlayAirClickThrough
    if (!isWindows || typeof report !== 'function') return
    let air = false
    const send = (next: boolean): void => {
      if (next === air) return
      air = next
      void Promise.resolve(report(next)).catch(() => {})
    }
    const onMove = (e: MouseEvent): void => {
      const page = [document.documentElement, document.body, document.getElementById('root')]
      send(e.buttons === 0 && isOverlayAir(e.target, rootRef.current, page))
    }
    document.addEventListener('mousemove', onMove, { passive: true })
    return () => {
      document.removeEventListener('mousemove', onMove)
      send(false)
    }
  }, [rootRef])
}
