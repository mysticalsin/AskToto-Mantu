import { useSyncExternalStore } from 'react'

/**
 * "Keep open": a pin on the answer panel that stops Hidden / Island rest from parking the overlay while the pointer is
 * away. Main holds the flag (it owns parking); this module is the renderer's view of it. Session only: nothing is saved,
 * so a restart starts unpinned unless "Always keep answers open" is on. Escape, Hide and Close still close the overlay
 * and drop the pin.
 */
let pinned = false
const listeners = new Set<() => void>()

export function isPinned(): boolean {
  return pinned
}

/** Set the pin. `tell` is false when main already knows (it unpinned itself on a forced park). */
export function setPinned(on: boolean, tell = true): void {
  if (pinned === on) return
  pinned = on
  if (tell) void window.toto?.setOverlayPinned?.(on)?.catch?.(() => undefined)
  listeners.forEach((l) => l())
}

export function usePinned(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    isPinned,
    () => false
  )
}

/** Escape closes the overlay, so it also lets go of the pin. Returns the unsubscribe. */
export function unpinOnEscape(): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') setPinned(false)
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}
