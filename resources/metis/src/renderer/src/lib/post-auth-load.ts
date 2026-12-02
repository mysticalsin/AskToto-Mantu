import type { AuthStatus, SignInResult } from '@shared/ipc'

/** How often to ask whether the Microsoft session is already saved while sign-in IPC is still out. */
export const POST_AUTH_POLL_MS = 200
/** Spinner cap once the browser flow has returned control to main. Past this, the wall stops spinning. */
export const POST_AUTH_POLL_CAP_MS = 8_000

export const POST_AUTH_STILL_FINISHING = 'Sign-in is taking too long. Try again.'

/**
 * The sign-in invoke stays pending while main runs account-switch cleanup after the session is
 * saved. The wall must leave the spinner as soon as auth status says the session exists, and it
 * must not spin past the cap when that status never arrives.
 */
export async function signInUntilSessionVisible(deps: {
  signIn: () => Promise<SignInResult>
  status: () => Promise<AuthStatus>
  sleep: (ms: number) => Promise<void>
  now: () => number
  pollMs?: number
  capMs?: number
}): Promise<SignInResult> {
  const pollMs = deps.pollMs ?? POST_AUTH_POLL_MS
  const capMs = deps.capMs ?? POST_AUTH_POLL_CAP_MS
  const started = deps.now()
  let result: SignInResult | undefined
  let failure: unknown
  let done = false
  void deps.signIn().then(
    (value) => {
      result = value
      done = true
    },
    (error) => {
      failure = error
      done = true
    }
  )

  while (!done && deps.now() - started < capMs) {
    try {
      const status = await deps.status()
      if (status.signedIn) {
        return { ok: true, configured: status.configured !== false, email: status.email }
      }
    } catch {
      // A missed status read is not a failed sign-in. The invoke can still finish.
    }
    if (done) break
    const left = capMs - (deps.now() - started)
    if (left <= 0) break
    await deps.sleep(Math.min(pollMs, left))
  }

  if (failure !== undefined) throw failure
  if (result !== undefined) return result
  return { ok: false, configured: true, error: POST_AUTH_STILL_FINISHING }
}
