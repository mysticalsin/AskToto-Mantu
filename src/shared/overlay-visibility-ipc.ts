/**
 * Overlay visibility push: main tells the overlay's own renderer whether its window is shown.
 *
 * The overlay runs with `backgroundThrottling: false`, so `document.visibilityState` stays "visible" while the
 * window is hidden or minimized. Orb loops read this signal to stop painting behind a hidden overlay.
 * Kept out of ipc.ts so the shared contract file does not grow.
 */
export const OVERLAY_VISIBILITY_IPC = {
  changed: 'overlay:visibility'
} as const

export interface OverlayVisibility {
  visible: boolean
  /** Increases with every message from one window, so a late message can never undo a newer one. */
  seq: number
}

/** The exact payload, or null. Extra keys, a non-boolean flag or a bad sequence number are refused. */
export function parseOverlayVisibility(raw: unknown): OverlayVisibility | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const keys = Object.keys(raw)
  if (keys.length !== 2 || !keys.includes('visible') || !keys.includes('seq')) return null
  const { visible, seq } = raw as Record<string, unknown>
  if (typeof visible !== 'boolean') return null
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null
  return { visible, seq }
}
