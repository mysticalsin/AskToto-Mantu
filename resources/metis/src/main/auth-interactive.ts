import type { AuthenticationResult, PublicClientApplication } from '@azure/msal-node'
import { SignInCancelled, armSignInCancel } from './auth-sign-in-attempt'

export const SIGN_IN_TIMEOUT_MS = 300_000

const page = (message: string): string =>
  `<html><body style="font-family:system-ui;background:#1a0033;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Métis</h2><p>${message}</p></div></body></html>`

/**
 * MSAL ends its own flow when its loopback receives an OAuth error, closing the server. It has no abort of its own,
 * so an early end (timeout, the wall's Cancel) posts that error here. Loopback hosts only, and the IPv4 literal:
 * MSAL binds 127.0.0.1 while its redirect says `localhost`.
 */
async function releaseLoopback(redirectUri: string): Promise<boolean> {
  try {
    const target = new URL('/', redirectUri)
    if (target.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(target.hostname)) return true
    target.hostname = '127.0.0.1'
    const response = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'error=access_denied&error_description=cancelled',
      signal: AbortSignal.timeout(5_000)
    })
    await response.text()
    return true
  } catch {
    return false // closed already, or not released: the caller retries a few times
  }
}

/** MSAL's loopback has no timeout of its own: keep releasing it after an early end until it lets go. */
async function releaseLoopbackWithRetry(redirectUri: string, settled: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 5 && !settled(); attempt++) {
    if (await releaseLoopback(redirectUri)) return
    await new Promise((resolve) => setTimeout(resolve, 1_000).unref?.())
  }
}

/**
 * The browser sign-in, the same flow as Novance Desktop (owner, 2026-11-20): MSAL's interactive request. Its loopback
 * binds 127.0.0.1 (no IPv6 trap) but redirects to http://localhost:<port>, the registered "http://localhost" redirect
 * of the "Mobile and desktop applications" platform; it adds PKCE and takes the code by form_post. Bounded by the
 * timeout and by the wall's "Cancel and start over" (auth-sign-in-attempt.ts), either of which settles at once.
 */
export async function interactiveSignIn(
  pca: PublicClientApplication,
  scopes: string[],
  openExternal: (url: string) => Promise<void>,
  timeoutMs = SIGN_IN_TIMEOUT_MS,
  /** True for the account the current, already validated session belongs to (kept after an early end). */
  isValidatedAccount: (username: string) => boolean = () => false
): Promise<AuthenticationResult> {
  let redirectUri = ''
  let ended: Error | null = null
  let flowSettled = false
  let stop!: (error: Error) => void
  const early = new Promise<never>((_, reject) => {
    stop = reject
  })
  // A cancel that lands before the race below exists must not surface as an unhandled rejection.
  early.catch(() => {})
  const end = (error: Error): void => {
    if (ended) return
    ended = error
    stop(error)
    if (redirectUri) void releaseLoopbackWithRetry(redirectUri, () => flowSettled)
  }
  const timer = setTimeout(() => end(new Error('Sign-in timed out.')), timeoutMs)
  if (!armSignInCancel(() => end(new SignInCancelled()))) {
    clearTimeout(timer)
    throw new SignInCancelled()
  }
  const flow = pca.acquireTokenInteractive({
    scopes,
    prompt: 'select_account',
    openBrowser: async (url) => {
      redirectUri = new URL(url).searchParams.get('redirect_uri') ?? ''
      // Ended while MSAL was still starting its server: throwing makes MSAL close it, and no browser opens.
      if (ended) throw ended
      await openExternal(url)
    },
    successTemplate: page('Signed in — you can close this window.'),
    errorTemplate: page('Sign-in failed.')
  })
  // After an early end nothing waits for the flow, but it may still finish (MSAL's code exchange writes tokens to the
  // cache). Those tokens never passed the tenant and domain checks, so purge them unless they belong to the account
  // of the validated session.
  flow.then(
    async (result) => {
      flowSettled = true
      const account = result.account
      if (!ended || !account || isValidatedAccount(account.username || '')) return
      await pca.getTokenCache().removeAccount(account).catch(() => {})
    },
    () => {
      flowSettled = true
    }
  )
  try {
    return await Promise.race([flow, early])
  } finally {
    clearTimeout(timer)
  }
}
