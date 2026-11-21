/**
 * UI sounds follow whether the person can see the window.
 * document.hidden stays false when the overlay is on another Space, so main publishes the fact.
 */

type Unsubscribe = () => void
type VisibleListener = (visible: boolean) => void

let userVisible = false
let bound = false
const listeners = new Set<VisibleListener>()

export function windowUserVisible(): boolean {
  return userVisible
}

export function setWindowUserVisible(visible: boolean): void {
  userVisible = visible
  for (const listener of listeners) listener(visible)
}

export function onWindowUserVisibleChange(listener: VisibleListener): Unsubscribe {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function bindWindowUserVisibleBridge(): void {
  if (bound || typeof window === 'undefined') return
  const subscribe = window.toto?.onWindowUserVisible
  if (typeof subscribe !== 'function') return
  bound = true
  subscribe((visible) => setWindowUserVisible(visible))
}
