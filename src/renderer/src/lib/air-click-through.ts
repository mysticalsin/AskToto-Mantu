import { useEffect, type RefObject } from 'react'
import { bindAskKeyWindow } from './ask-key-window'
import { isWindows } from './keys'

/**
 * Windows: clicks in the transparent air around the widget pass through to the app underneath.
 * The air is the overlay root (its glow padding) and the page around it. Anything painted inside
 * the root is the widget. Main decides the window ignore and forwards moves while ignoring.
 */

export interface AirClickDocument {
  documentElement: unknown
  body: unknown
  getElementById(id: string): unknown
  addEventListener(
    type: string,
    listener: (event: { buttons: number; target: unknown }) => void,
    options?: { passive?: boolean }
  ): void
  removeEventListener(type: string, listener: (event: { buttons: number; target: unknown }) => void): void
}

export interface AirClickView {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

export function isOverlayAir(target: unknown, root: unknown, page: readonly unknown[]): boolean {
  return target != null && (target === root || page.includes(target))
}

/** The next air report, or null when nothing changed. Off Windows, or with a button held, no new air. */
export function airTransition(input: {
  windows: boolean
  buttons: number
  target: unknown
  root: unknown
  page: readonly unknown[]
  reported: boolean
}): boolean | null {
  if (!input.windows) return null
  const next = input.buttons === 0 && isOverlayAir(input.target, input.root, input.page)
  return next === input.reported ? null : next
}

function settle(result: unknown): void {
  if (result !== null && typeof result === 'object' && 'then' in result) {
    void Promise.resolve(result).catch(() => {})
  }
}

/** Listen for air and widget transitions. Blur and leaving the document clear a stale air report.
 * Cleanup reports the pointer is back on the widget. Off Windows, this listens to nothing.
 */
export function bindAirClickThrough(
  doc: AirClickDocument,
  report: (air: boolean) => unknown,
  root: () => unknown,
  windows: boolean,
  view?: AirClickView
): () => void {
  if (!windows) return () => undefined
  let reported = false
  const send = (next: boolean): void => {
    if (next === reported) return
    reported = next
    try {
      settle(report(next))
    } catch {
      /* a bad report must not break the next move */
    }
  }
  const onMove = (event: { buttons: number; target: unknown }): void => {
    const next = airTransition({
      windows: true,
      buttons: event.buttons,
      target: event.target,
      root: root(),
      page: [doc.documentElement, doc.body, doc.getElementById('root')],
      reported
    })
    if (next !== null) send(next)
  }
  const onLeave = (): void => {
    send(false)
  }
  doc.addEventListener('mousemove', onMove, { passive: true })
  doc.addEventListener('mouseleave', onLeave)
  view?.addEventListener('blur', onLeave)
  return () => {
    doc.removeEventListener('mousemove', onMove)
    doc.removeEventListener('mouseleave', onLeave)
    view?.removeEventListener('blur', onLeave)
    send(false)
  }
}

export function useAirClickThrough(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const stopTyping = bindAskKeyWindow(document, window.toto?.focusOverlayForTyping)
    const report = window.toto?.setOverlayAirClickThrough
    if (typeof report !== 'function') return stopTyping
    const stopAir = bindAirClickThrough(document, (air) => report(air), () => rootRef.current, isWindows, window)
    return () => {
      stopTyping()
      stopAir()
    }
  }, [rootRef])
}
