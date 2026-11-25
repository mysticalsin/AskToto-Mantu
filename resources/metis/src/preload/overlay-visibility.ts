import type { IpcRenderer } from 'electron'
import { OVERLAY_VISIBILITY_IPC, parseOverlayVisibility } from '../shared/overlay-visibility-ipc'

type Unsub = () => void

/**
 * Overlay visibility bridge. Read-only: the renderer can subscribe, nothing more. Main sends it only to the
 * overlay's own webContents (main/lifecycle/overlay-visibility.ts). Every payload is validated and one older
 * than a payload already delivered is dropped, so a late message cannot undo a newer one.
 * The latest state is kept and replayed to each new subscriber: after a renderer reload while the overlay is
 * hidden, main answers did-finish-load before any orb has mounted, and that hidden state must not be lost.
 */
export function createOverlayVisibilityPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener'>): {
  overlayVisibility: { onChange(cb: (visible: boolean) => void): Unsub }
} {
  let highest = -1
  let latest: boolean | null = null
  const listeners = new Set<(visible: boolean) => void>()
  const deliver = (listener: (visible: boolean) => void, visible: boolean): void => {
    try {
      listener(visible)
    } catch {
      /* a throwing subscriber must not break the bridge */
    }
  }
  const onMessage = (_event: unknown, raw: unknown): void => {
    const parsed = parseOverlayVisibility(raw)
    if (!parsed || parsed.seq <= highest) return
    highest = parsed.seq
    latest = parsed.visible
    for (const listener of [...listeners]) deliver(listener, parsed.visible)
  }
  ipc.on(OVERLAY_VISIBILITY_IPC.changed, onMessage)
  return {
    overlayVisibility: {
      onChange(cb) {
        listeners.add(cb)
        if (latest !== null) deliver(cb, latest)
        return () => {
          listeners.delete(cb)
        }
      }
    }
  }
}
