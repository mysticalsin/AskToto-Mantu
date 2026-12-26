/**
 * Window chrome for the Métis overlay window.
 *
 * Windows: overlay stays out of the Windows Taskbar (`skipTaskbar: true`) and lives in the system tray / floating
 * overlay. "Keep Métis above other windows" (`keepOnTop`) pins the overlay above other windows during calls; the
 * full-screen first-run tour is never pinned, so it can always be switched away from.
 *
 * macOS: overlay chrome (no Dock/switcher entry via LSUIElement + accessory activation policy, pinned on top at
 * screen-saver level so the full-screen onboarding stage covers the menu bar and Dock edge-to-edge on Electron 43+
 * where simpleFullScreen is disabled). Onboarding is minimizable so users can step away to another app and restore
 * from the menu-bar tray; normal overlay bar stays non-minimizable. During interactive SSO sign-in,
 * `createSsoOverlayHandoff` temporarily drops alwaysOnTop and blurs right before launching the browser, then restores
 * full-screen pinning on return.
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
  return { skipTaskbar: true, minimizable: true, pinnedOnTop: input.keepOnTop && !unpinnedOnboarding }
}
