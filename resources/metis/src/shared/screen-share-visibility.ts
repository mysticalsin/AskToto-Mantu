/**
 * Hide-from-share is Electron `setContentProtection` (Windows capture exclusion, macOS window
 * sharing none). It is opt-in. A missing value stays visible, so onboarding and the bar — both
 * drawn in the overlay window — appear in a screen share until the user turns the eye on.
 */
export const CONTENT_PROTECTION_DEFAULT = false

export function hiddenFromScreenShare(contentProtection: boolean | null | undefined): boolean {
  return contentProtection ?? CONTENT_PROTECTION_DEFAULT
}
