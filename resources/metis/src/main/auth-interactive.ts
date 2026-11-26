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
async function releaseLoopback(redirectUri: string): Promise<void> {
  try {
    const target = new URL('/', redirectUri)
    if (target.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(target.hostname)) return
    target.hostname = '127.0.0.1'
    const response = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'error=access_denied&error_description=cancelled',
      signal: AbortSignal.timeout(5_000)
    })
    await response.text()
  } catch {
    /* the server already closed */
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
  timeoutMs = SIGN_IN_TIMEOUT_MS
): Promise<AuthenticationResult> {
  let redirectUri = ''
  let ended: Error | null = null
  let stop!: (error: Error) => void
  const early = new Promise<never>((_, reject) => {
    stop = reject
  })
  const end = (error: Error): void => {
    if (ended) return
    ended = error
    stop(error)
    if (redirectUri) void releaseLoopback(redirectUri)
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
  // After an early end the flow settles on its own once the loopback is released; nothing waits for it.
  flow.catch(() => {})
  try {
    return await Promise.race([flow, early])
  } finally {
    clearTimeout(timer)
  }
}
