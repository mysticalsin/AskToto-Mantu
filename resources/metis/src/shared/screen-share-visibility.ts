/**
 * Hide-from-share is Electron `setContentProtection` (Windows capture exclusion, macOS window
 * sharing none). It is opt-in. A missing value stays visible, so onboarding and the bar — both
 * drawn in the overlay window — appear in a screen share until the user turns the eye on.
 */
export const CONTENT_PROTECTION_DEFAULT = false

export function hiddenFromScreenShare(contentProtection: boolean | null | undefined): boolean {
  return contentProtection ?? CONTENT_PROTECTION_DEFAULT
}

/** Electron only hides a window from capture on macOS and Windows. */
export function screenShareHideSupported(platform: 'mac' | 'windows' | 'linux'): boolean {
  return platform !== 'linux'
}

export const SCREEN_SHARE_HIDE_UNAVAILABLE =
  'Hiding Métis from a screen share is not available on this computer.'

/** Private View is not the bar eye. The eye hides the window from a share only where that works. */
export function privateViewEyeNote(platform: 'mac' | 'windows' | 'linux'): string {
  if (!screenShareHideSupported(platform)) {
    return `Separate from the eye button on the bar. ${SCREEN_SHARE_HIDE_UNAVAILABLE}`
  }
  return 'Separate from the eye button on the bar, which only hides Métis in a screen share.'
}
