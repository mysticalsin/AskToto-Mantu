import type { AuthStatus, SignInResult } from '@shared/ipc'

/** How often to ask whether the Microsoft session is already saved while sign-in IPC is still out. */
export const POST_AUTH_POLL_MS = 200
/**
 * Maximum wall spinner time while the browser sign-in and post-auth cleanup run.
 * Must exceed main's interactive browser timeout (300_000 ms) so normal MFA / account selection
 * in Chrome, Safari, or Edge never trips a false timeout after 8 seconds.
 */
export const POST_AUTH_POLL_CAP_MS = 310_000

export const POST_AUTH_STILL_FINISHING = 'Sign-in is taking too long. Try again.'

/**
 * The sign-in invoke stays pending while the user completes Microsoft SSO in their browser and
 * main runs post-auth cleanup. The wall leaves the spinner immediately when `signIn()` settles
 * OR as soon as `authStatus()` reports `signedIn: true`, and stops spinning past `capMs`.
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
  let notifyDone: (() => void) | null = null
  const settled = new Promise<void>((resolve) => {
    notifyDone = resolve
  })
  void deps.signIn().then(
    (value) => {
      result = value
      done = true
      notifyDone?.()
    },
    (error) => {
      failure = error
      done = true
      notifyDone?.()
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
    await Promise.race([deps.sleep(Math.min(pollMs, left)), settled])
  }

  if (failure !== undefined) throw failure
  if (result !== undefined) return result
  return { ok: false, configured: true, error: POST_AUTH_STILL_FINISHING }
}
