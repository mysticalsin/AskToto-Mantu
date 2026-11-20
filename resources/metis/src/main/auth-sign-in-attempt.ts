/**
 * The one interactive work-account sign-in allowed at a time. auth.ts signIn() claims the latch before its first
 * await and releases it in its finally. Once its loopback server exists it arms the abort that cancelSignIn() runs,
 * so the sign-in wall's "Cancel and start over" closes the server and settles signIn() at once instead of leaving
 * both to the five minute timeout. Module state on purpose: the latch guards one process-wide browser flow.
 */
export class SignInCancelled extends Error {
  constructor() {
    super('Sign-in was cancelled.')
  }
}

let attempt: { cancelled: boolean; abort: (() => void) | null } | null = null

export function signInInFlight(): boolean {
  return attempt !== null
}

/** Claims the latch. Callers check signInInFlight() first: a backoff refusal must not claim it. */
export function beginSignIn(): void {
  attempt = { cancelled: false, abort: null }
}

/**
 * Installs what cancelSignIn() runs. Returns false, after running `abort` at once, when the cancel already came
 * before the server was up, so the caller stops there and never listens or opens the browser.
 */
export function armSignInCancel(abort: () => void): boolean {
  if (!attempt) return false
  if (attempt.cancelled) {
    abort()
    return false
  }
  attempt.abort = abort
  return true
}

export function endSignIn(): void {
  attempt = null
}

/** The wall's "Cancel and start over". A no-op when nothing is in flight; the abort runs once. */
export function cancelSignIn(): void {
  if (!attempt) return
  attempt.cancelled = true
  const abort = attempt.abort
  attempt.abort = null
  abort?.()
}
