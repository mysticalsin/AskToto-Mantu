/**
 * Window chrome for the Métis overlay window (owner decision 2026-11-18).
 *
 * Windows: an ordinary app window. It has a taskbar button, can be minimized (taskbar click, Win+Down, Win+D) and sits
 * in the normal window order, so other apps and Alt+Tab keep working. "Keep Métis above other windows"
 * (`keepOnTop`) pins the overlay above everything for people who want the floating copilot during calls; the
 * full-screen first-run tour is never pinned, so it can always be switched away from.
 *
 * macOS: overlay chrome (no Dock/switcher entry, pinned on top at screen-saver level so the
 * full-screen onboarding / lady stage covers the menu bar and Dock edge-to-edge on Electron 43+ where
 * simpleFullScreen is disabled). Onboarding is minimizable so users can step away to another app and
 * restore from the Dock or menu-bar tray; normal overlay bar stays non-minimizable. During interactive
 * SSO sign-in, `createSsoOverlayHandoff` temporarily drops alwaysOnTop and blurs right before launching
 * the browser, then restores full-screen pinning on return.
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
  onboardingWindowed?: boolean
}): OverlayAppWindow {
  if (input.platform !== 'win32') {
    const unpinnedWindowed = input.onboardingLive && input.onboardingWindowed === true
    return { skipTaskbar: true, minimizable: input.onboardingLive, pinnedOnTop: !unpinnedWindowed }
  }
  const fullScreenTour = input.onboardingLive && !input.transparent
  const unpinnedOnboarding = fullScreenTour || (input.onboardingLive && input.onboardingWindowed === true)
  return { skipTaskbar: false, minimizable: true, pinnedOnTop: input.keepOnTop && !unpinnedOnboarding }
}
