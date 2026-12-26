import { createHash, randomBytes } from 'node:crypto'
import type { AccountInfo, AuthenticationResult, PublicClientApplication } from '@azure/msal-node'
import { SignInCancelled, armSignInCancel } from './auth-sign-in-attempt'
import { listenLoopback, type LoopbackListener } from './loopback-form-post'

export { isLoopbackAddress } from './loopback-form-post'

export const SIGN_IN_TIMEOUT_MS = 300_000

const page = (message: string): string =>
  `<html><body style="font-family:system-ui;background:#1a0033;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Métis</h2><p>${message}</p></div></body></html>`

/** What an early end needs to know about the already validated session, and how to drop an unvalidated account. */
export type SignInSession = {
  /** True for the account the current, already validated session belongs to (kept after an early end). */
  isValidatedAccount: (username: string) => boolean
  /**
   * Drops an account that was never validated (auth-account-purge.ts): the whole cache when no validated session
   * exists, else just that account.
   */
  purge: (account: AccountInfo | null) => Promise<void>
  /** The PKCE pair for this flow. MSAL's generator in production; a local one when none is given. */
  pkce?: () => Promise<{ verifier: string; challenge: string }>
}

const NO_SESSION: SignInSession = {
  isValidatedAccount: () => false,
  purge: async () => {}
}

const localPkce = async (): Promise<{ verifier: string; challenge: string }> => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/**
 * MSAL's client_info is base64url JSON `{ uid, utid }`. The form_post field is request data: pass it on only when it
 * has exactly that shape, else drop it (MSAL then reads client_info from the token response itself).
 */
const validClientInfo = (raw: string | null): string | undefined => {
  if (!raw || raw.length > 1024 || !/^[A-Za-z0-9_-]+={0,2}$/.test(raw)) return undefined
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const { uid, utid } = parsed as Record<string, unknown>
    const id = /^[A-Za-z0-9._-]{1,128}$/
    return typeof uid === 'string' && typeof utid === 'string' && id.test(uid) && id.test(utid) ? raw : undefined
  } catch {
    return undefined
  }
}

let attemptSeq = 0

/**
 * The browser sign-in on a loopback listener of our own, with PKCE, a state nonce and response_mode=form_post (the
 * code is never in the address bar or the history). The redirect URI is `http://localhost:<port>`, the registered
 * "http://localhost" redirect of the "Mobile and desktop applications" platform (the port is ignored), so the app
 * registration is unchanged. Windows may resolve `localhost` to ::1 or to 127.0.0.1, so the same port is listened on
 * both loopback addresses (and nothing else); a port taken on one family is retried on a new one. Bounded by the
 * timeout and by the wall's "Cancel and start over" (auth-sign-in-attempt.ts), either of which closes the listeners.
 */
export async function interactiveSignIn(
  pca: PublicClientApplication,
  scopes: string[],
  openExternal: (url: string) => Promise<void>,
  timeoutMs = SIGN_IN_TIMEOUT_MS,
  session: SignInSession = NO_SESSION
): Promise<AuthenticationResult> {
  const { verifier, challenge } = await (session.pkce ?? localPkce)()
  const state = randomBytes(16).toString('hex')
  let loopback: LoopbackListener | undefined
  const attempt = ++attemptSeq
  let ended: Error | null = null
  let stop!: (error: Error) => void
  const early = new Promise<never>((_, reject) => {
    stop = reject
  })
  // An end that lands before the race below exists must not surface as an unhandled rejection.
  early.catch(() => {})
  const closeServer = (): void => {
    loopback?.close()
  }
  const end = (error: Error): void => {
    if (ended) return
    ended = error
    closeServer()
    stop(error)
  }
  const timer = setTimeout(() => end(new Error('Sign-in timed out.')), timeoutMs)
  if (!armSignInCancel(() => end(new SignInCancelled()))) {
    clearTimeout(timer)
    throw new SignInCancelled()
  }

  const flow = (async (): Promise<AuthenticationResult> => {
    loopback = await listenLoopback({
      state,
      page: (ok) => page(ok ? 'Signed in — you can close this window.' : 'Sign-in failed.')
    })
    const { redirectUri } = loopback
    if (ended) {
      closeServer()
      throw ended
    }
    const url = await pca.getAuthCodeUrl({
      scopes,
      redirectUri,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      prompt: 'select_account',
      state,
      responseMode: 'form_post'
    } as Parameters<PublicClientApplication['getAuthCodeUrl']>[0])
    // Ended while the URL was being built: no browser opens.
    if (ended) throw ended
    await openExternal(url)
    const got = await loopback.answer
    if (got.kind === 'error') throw new Error(got.text || 'No authorization code returned.')
    const clientInfo = validClientInfo(got.clientInfo)
    return pca.acquireTokenByCode({
      code: got.code,
      scopes,
      redirectUri,
      codeVerifier: verifier,
      ...(clientInfo ? { clientInfo } : {})
    })
  })()
  // The race below stops waiting at an early end, but a code exchange already under way may still finish and write
  // tokens to the cache. They never passed the tenant and domain checks: purge them unless they belong to the
  // validated session.
  flow.then(
    async (result) => {
      // A newer attempt may have validated the same account since: its tokens are not this attempt's to purge.
      if (!ended || attempt !== attemptSeq) return
      const account = result.account ?? null
      if (account && session.isValidatedAccount(account.username || '')) return
      await session.purge(account).catch(() => {})
    },
    () => {}
  )
  try {
    return await Promise.race([flow, early])
  } finally {
    clearTimeout(timer)
    closeServer()
  }
}
