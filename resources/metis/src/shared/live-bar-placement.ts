import { migrateOverlayLayout } from './overlay-chrome'
import { migrateOverlayPlacement, parseOverlayPlacement, type OverlayPlacement } from './overlay-placement'

/**
 * Where the live bar sits for one settings layer.
 * A missing or malformed value is a fresh profile: top center.
 * A saved right edge is the old chat sidecar. It reads back as top center.
 * A saved top center is returned unchanged.
 */
export function resolveLiveBarPlacement(raw: unknown): OverlayPlacement {
  if (raw === null || typeof raw !== 'object') return 'top-center'
  const migrated = migrateOverlayPlacement(raw as Record<string, unknown>)
  if (migrated) return migrated
  return parseOverlayPlacement((raw as { overlayPlacement?: unknown }).overlayPlacement)
}

/**
 * Read-time overlay normalization for one settings layer.
 * Layout migration stays as it was. A saved right edge becomes top center.
 * A missing key stays missing, so a managed value can still win.
 * A malformed value is dropped so the fresh default (top center) applies.
 */
export function applyReadTimeOverlay(raw: Record<string, unknown>): void {
  const overlayLayout = migrateOverlayLayout(raw)
  if (overlayLayout) raw.overlayLayout = overlayLayout
  const migrated = migrateOverlayPlacement(raw)
  if (migrated) {
    raw.overlayPlacement = migrated
    return
  }
  if (!('overlayPlacement' in raw)) return
  const placement = resolveLiveBarPlacement(raw)
  if (raw.overlayPlacement !== placement) delete raw.overlayPlacement
}
