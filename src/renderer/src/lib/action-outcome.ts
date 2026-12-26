import type { AuthStatus } from '@shared/ipc'

/**
 * One plain sentence for a Listen or Capture click that cannot run, so a press never ends in silence.
 * A pass-through install (no sign-in to do) is never blocked here; main still enforces every gate.
 */
export const SIGN_IN_TO_LISTEN = 'Sign in to start listening.'
export const SIGN_IN_TO_CAPTURE = 'Sign in to capture your screen.'
export const ALLOW_SCREEN_RECORDING = 'Allow Screen Recording in System Settings to capture.'

/** True only while a real sign-in is required and has not happened. `null` status (still loading) blocks nothing here. */
function signInMissing(auth: Pick<AuthStatus, 'configured' | 'enforced' | 'signedIn'> | null | undefined): boolean {
  return !!auth && (auth.configured || auth.enforced === true) && !auth.signedIn
}

export function listenGate(auth: Parameters<typeof signInMissing>[0]): string | null {
  return signInMissing(auth) ? SIGN_IN_TO_LISTEN : null
}

export function captureGate(auth: Parameters<typeof signInMissing>[0]): string | null {
  return signInMissing(auth) ? SIGN_IN_TO_CAPTURE : null
}

/** How the Screen Recording refusal reads when main gives no more specific words of its own. */
export function captureFailureSentence(raw: string, needsScreenPermission: boolean): string | null {
  const text = raw.trim()
  if (text) return text
  return needsScreenPermission ? ALLOW_SCREEN_RECORDING : null
}

/** Says why a click cannot run, on the notice line. True when it was blocked, so the caller stops there. */
export function noticeIfBlocked(sentence: string | null, notify: (sentence: string) => void): boolean {
  if (sentence === null) return false
  notify(sentence)
  return true
}
