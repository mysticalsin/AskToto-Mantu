export const WORKSPACE_PIN_OPTIONS = {
  visibleOnFullScreen: true,
  skipTransformProcessType: true
} as const

type WorkspacePinOptions = { visibleOnFullScreen: boolean; skipTransformProcessType?: boolean }

export type WorkspacePinnedWindow = {
  setVisibleOnAllWorkspaces: (visible: boolean, options: WorkspacePinOptions) => void
  isVisible?: () => boolean
  once?: (event: 'show', listener: () => void) => void
}

const workspacePinnedWindows = new WeakSet<object>()
const deferredUntilShown = new WeakSet<object>()

/**
 * Pin after the window is shown. Doing it earlier is dropped by macOS, and the default
 * process-type flip hides an LSUIElement window again as soon as the user returns to a full-screen app.
 */
export function pinWindowOnAllWorkspaces(
  overlay: WorkspacePinnedWindow,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === 'win32' || workspacePinnedWindows.has(overlay)) return
  if (overlay.isVisible && !overlay.isVisible()) {
    if (deferredUntilShown.has(overlay) || !overlay.once) return
    deferredUntilShown.add(overlay)
    overlay.once('show', () => {
      deferredUntilShown.delete(overlay)
      pinWindowOnAllWorkspaces(overlay, platform)
    })
    return
  }
  overlay.setVisibleOnAllWorkspaces(true, WORKSPACE_PIN_OPTIONS)
  workspacePinnedWindows.add(overlay)
}

/** Re-apply the pin on activate. skipTransformProcessType keeps the Dock hidden and the window up. */
export function reassertWindowOnAllWorkspaces(
  overlay: WorkspacePinnedWindow,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === 'win32') return
  overlay.setVisibleOnAllWorkspaces(true, WORKSPACE_PIN_OPTIONS)
  workspacePinnedWindows.add(overlay)
}
