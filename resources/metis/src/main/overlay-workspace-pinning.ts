import {
  bindOverlayTypingTarget,
  isOverlayTypingWindow,
  overlayWorkspacePinOptions
} from './windows/overlay-key-window'

export type WorkspacePinnedWindow = {
  setVisibleOnAllWorkspaces: (
    visible: boolean,
    options: { visibleOnFullScreen: boolean; skipTransformProcessType?: boolean }
  ) => void
}

const workspacePinnedWindows = new WeakSet<object>()

/** Windows leaves the overlay in the app layer. It still has to become the key window for Ask. */
export function lowerOverlayWindow(
  overlay: WorkspacePinnedWindow & { setAlwaysOnTop(flag: boolean): void }
): void {
  if (isOverlayTypingWindow(overlay)) bindOverlayTypingTarget(overlay)
  overlay.setAlwaysOnTop(false)
}

/**
 * Pin the overlay on every Space, including fullscreen. The app is already
 * UIElement, so the pin must not flip the process type: that flip drops the
 * key window and the Ask field never receives letters. Once per window, because
 * a repeat still hides the window for a moment on older Electron.
 */
export function pinWindowOnAllWorkspaces(
  overlay: WorkspacePinnedWindow,
  platform: NodeJS.Platform = process.platform
): void {
  if (isOverlayTypingWindow(overlay)) bindOverlayTypingTarget(overlay)
  if (platform === 'win32' || workspacePinnedWindows.has(overlay)) return
  overlay.setVisibleOnAllWorkspaces(true, overlayWorkspacePinOptions())
  workspacePinnedWindows.add(overlay)
}
