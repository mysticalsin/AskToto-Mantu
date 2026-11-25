import type { IpcRenderer } from 'electron'
import { OVERLAY_VISIBILITY_IPC, parseOverlayVisibility } from '../shared/overlay-visibility-ipc'

type Unsub = () => void

/**
 * Overlay visibility bridge. Read-only: the renderer can subscribe, nothing more. Main sends it only to the
 * overlay's own webContents (main/lifecycle/overlay-visibility.ts). Every payload is validated and one older
 * than a payload already delivered is dropped, so a late message cannot undo a newer one.
 */
export function createOverlayVisibilityPreloadApi(ipc: Pick<IpcRenderer, 'on' | 'removeListener'>): {
  overlayVisibility: { onChange(cb: (visible: boolean) => void): Unsub }
} {
  let highest = -1
  const listeners = new Set<(visible: boolean) => void>()
  const onMessage = (_event: unknown, raw: unknown): void => {
    const parsed = parseOverlayVisibility(raw)
    if (!parsed || parsed.seq <= highest) return
    highest = parsed.seq
    for (const listener of [...listeners]) {
      try {
        listener(parsed.visible)
      } catch {
        /* a throwing subscriber must not break the bridge */
      }
    }
  }
  ipc.on(OVERLAY_VISIBILITY_IPC.changed, onMessage)
  return {
    overlayVisibility: {
      onChange(cb) {
        listeners.add(cb)
        return () => {
          listeners.delete(cb)
        }
      }
    }
  }
}
