/** What to tell someone whose screenshot ask hit a provider that cannot read images: only options that work now. */
export function visionSwitchAdvice(a: {
  blocked: string
  candidates: readonly string[]
  isReady: (p: string) => boolean
  restricted: boolean
  label: (p: string) => string
}): string {
  const target = a.candidates.find((p) => p !== a.blocked && a.isReady(p))
  if (target) return `Switch to ${a.label(target)} in Settings, or ask without a screen capture.`
  return a.restricted && a.candidates.length === 0
    ? "Your organization's approved providers can't read screenshots, so ask without a screen capture."
    : 'Sign in for company AI in Settings, or ask without a screen capture.'
}

/** What a screenshot ask says when the provider cannot read images and the on-device text reader found nothing on the
 *  frame (a locked or blank screen, no window in view). It asks for a better frame; it never sends anyone to sign in. */
export const NO_SCREEN_TEXT_MESSAGE =
  "I couldn't read any text on your screen. Make sure the window you want is visible, then try again."
