import { useEffect, useState } from 'react'
import { createSnapshotOrder } from './snapshot-order'

/**
 * use-bridge-state.ts — one push/pull state bridge read in order (G30, shared with the G52 peek).
 * Subscribes to `onState`, then asks `getState`; a late `getState` reply never overwrites a newer push.
 */

export type Unsub = () => void
export interface StateBridge<T> {
  getState(): Promise<T | null>
  onState(cb: (state: T) => void): Unsub
}

/** A `window.toto` member that looks like a state bridge, or undefined when that feature is not built. */
export function pickBridge<T>(value: unknown): T | undefined {
  return value && typeof (value as { onState?: unknown }).onState === 'function' ? (value as T) : undefined
}

export function totoMembers(): Record<string, unknown> {
  if (typeof window === 'undefined') return {}
  return (window as unknown as { toto?: Record<string, unknown> }).toto ?? {}
}

/** Non-React core of `useBridgeState`: calls `emit` with each admitted snapshot until the returned stop runs. */
export function watchStateBridge<T>(bridge: StateBridge<T>, emit: (state: T) => void): Unsub {
  let live = true
  // A late getState reply must not overwrite a newer push (Codex G30 review P1).
  const order = createSnapshotOrder()
  const off = bridge.onState((next) => {
    if (live && order.push(next)) emit(next)
  })
  void bridge
    .getState()
    .then((next) => {
      if (live && next !== null && order.pull(next)) emit(next)
    })
    .catch(() => {})
  return () => {
    live = false
    off()
  }
}

export function useBridgeState<T>(bridge: StateBridge<T> | undefined): T | null {
  const [state, setState] = useState<T | null>(null)
  useEffect(() => (bridge ? watchStateBridge(bridge, setState) : undefined), [bridge])
  return state
}
