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
export function lowerOverlayWindow(overlay: WorkspacePinnedWindow & { setAlwaysOnTop(flag: boolean): void }): void {
  if (isOverlayTypingWindow(overlay)) bindOverlayTypingTarget(overlay)
  overlay.setAlwaysOnTop(false)
}

/**
 * Pin a window on every Space, including fullscreen. The app is already
 * UIElement, so the pin must not flip the process type: that flip drops the
 * key window and the Ask field never receives letters. Once per window, because
 * a repeat still hides the window for a moment on older Electron.
 */
export function pinWindowOnAllWorkspaces(
  window: WorkspacePinnedWindow,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === 'win32' || workspacePinnedWindows.has(window)) return
  window.setVisibleOnAllWorkspaces(true, overlayWorkspacePinOptions())
  workspacePinnedWindows.add(window)
}

/** The overlay alone holds the Ask field. The coach, the dictation pill or a confirm window must not take its keys. */
export function pinOverlayOnAllWorkspaces(
  overlay: WorkspacePinnedWindow,
  platform: NodeJS.Platform = process.platform
): void {
  if (isOverlayTypingWindow(overlay)) bindOverlayTypingTarget(overlay)
  pinWindowOnAllWorkspaces(overlay, platform)
}
