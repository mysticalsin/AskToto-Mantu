/**
 * Window chrome for the Métis overlay window (owner decision 2026-11-18).
 *
 * Windows and Linux: an ordinary app window. It has a taskbar button, can be minimized, and sits in the
 * normal window order, so other apps and Alt+Tab keep working. "Keep Métis above other windows"
 * (`keepOnTop`) pins the overlay above everything for people who want the floating copilot during calls; the
 * full-screen first-run tour is never pinned, so it can always be switched away from.
 *
 * macOS: unchanged overlay chrome (no Dock/switcher entry, not minimizable, pinned on top).
 */
export interface OverlayAppWindow {
  skipTaskbar: boolean
  minimizable: boolean
  pinnedOnTop: boolean
}

export function overlayAppWindow(input: {
  platform: NodeJS.Platform
  onboardingLive: boolean
  transparent: boolean
  keepOnTop: boolean
}): OverlayAppWindow {
  if (input.platform === 'darwin') return { skipTaskbar: true, minimizable: false, pinnedOnTop: true }
  const fullScreenTour = input.onboardingLive && !input.transparent
  return { skipTaskbar: false, minimizable: true, pinnedOnTop: input.keepOnTop && !fullScreenTour }
}
