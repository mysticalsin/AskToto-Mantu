/**
 * Hide-from-share is Electron `setContentProtection` (Windows capture exclusion, macOS window
 * sharing none). It is opt-in. A missing value stays visible, so onboarding and the bar — both
 * drawn in the overlay window — appear in a screen share until the user turns the eye on.
 */
export const CONTENT_PROTECTION_DEFAULT = false

/**
 * Electron hides a window from a share on macOS and Windows only. Elsewhere the window stays visible
 * whatever the setting says. Read from the renderer's navigator; the main process has no window.
 */
export function systemCanHideWindows(
  platform = (globalThis as { window?: { navigator?: { platform?: string } } }).window?.navigator?.platform ?? ''
): boolean {
  return !/linux/i.test(platform)
}

/** The state in force: the setting, on a system that can carry it out. */
export function hiddenFromScreenShare(contentProtection: boolean | null | undefined, platform?: string): boolean {
  return systemCanHideWindows(platform) && (contentProtection ?? CONTENT_PROTECTION_DEFAULT)
}

/** Who can see Métis on a shared screen. `hint` says how to change it, and is left out where nobody can. */
export function screenShareSentence(
  hidden: boolean,
  locked: boolean,
  hint = hidden ? 'Click to make Métis visible.' : 'Click to hide Métis.',
  platform?: string
): string {
  if (!systemCanHideWindows(platform)) return 'Visible in screen share. This computer cannot hide Métis.'
  const state = hidden ? 'Hidden from screen share' : 'Visible in screen share'
  return locked ? `${state}: managed by your organization` : `${state}. ${hint}`
}

/** The line under Settings' "Hide from screen capture". */
export function hideFromCaptureDescription(platform?: string): string {
  return systemCanHideWindows(platform)
    ? 'Hides the Métis window from screen capture and sharing so people you share with never see it. Screen questions still work.'
    : 'This computer cannot hide a window from screen sharing, so Métis stays visible to people you share with.'
}
