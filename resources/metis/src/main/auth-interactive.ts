import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AccountInfo, AuthenticationResult, PublicClientApplication } from '@azure/msal-node'
import { SignInCancelled, armSignInCancel } from './auth-sign-in-attempt'

export const SIGN_IN_TIMEOUT_MS = 300_000

const page = (message: string): string =>
  `<html><body style="font-family:system-ui;background:#1a0033;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Métis</h2><p>${message}</p></div></body></html>`

/** What an early end needs to know about the already validated session, and how to drop an unvalidated account. */
export type SignInSession = {
  /** True for the account the current, already validated session belongs to (kept after an early end). */
  isValidatedAccount: (username: string) => boolean
  /**
   * Removes the account from the token cache and wipes the cache if that fails. With no account (null) it wipes the
   * cache, unless a validated session exists whose tokens share it.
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

type Captured = { code: string; redirectUri: string; clientInfo: string | null }

/** Only the machine's own loopback may talk to the listener (IPv4, IPv6, or IPv4 mapped into IPv6). */
export const isLoopbackAddress = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

const sameState = (given: string | null, expected: string): boolean => {
  const a = Buffer.from(given ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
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
  const servers: Server[] = []
  const attempt = ++attemptSeq
  let ended: Error | null = null
  let stop!: (error: Error) => void
  const early = new Promise<never>((_, reject) => {
    stop = reject
  })
  // An end that lands before the race below exists must not surface as an unhandled rejection.
  early.catch(() => {})
  const closeServer = (): void => {
    for (const server of servers) {
      server.close()
      server.closeAllConnections?.()
    }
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

  const capture = (): Promise<Captured> =>
    new Promise<Captured>((resolve, reject) => {
      let redirectUri = ''
      const handle = (req: IncomingMessage, res: ServerResponse): void => {
        const reply = (status: number, text: string): void => {
          res.writeHead(status, { 'Content-Type': 'text/plain' })
          res.end(text)
        }
        try {
          if (!isLoopbackAddress(req.socket.remoteAddress)) return reply(403, 'Forbidden.')
          const query = new URL(req.url || '/', 'http://localhost').searchParams
          if (req.method !== 'POST') {
            // A code or error in the address is never taken: the tenant answers by form_post only.
            if (query.has('code') || query.has('error')) return reply(400, 'Use form_post.')
            res.writeHead(204)
            res.end()
            return
          }
          let body = ''
          req.on('data', (chunk: Buffer) => {
            if (body.length < 16_384) body += chunk.toString()
          })
          req.on('end', () => {
            try {
              const params = new URLSearchParams(body)
              const code = params.get('code')
              const err = params.get('error_description') || params.get('error')
              // Stray posts (probes) are ignored: keep listening for the real answer.
              if (!code && !err) return reply(200, '')
              if (!sameState(params.get('state'), state)) return reply(400, 'Invalid state.')
              res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
              res.end(code ? page('Signed in — you can close this window.') : page('Sign-in failed.'))
              closeServer()
              if (code) resolve({ code, redirectUri, clientInfo: params.get('client_info') })
              else reject(new Error(err || 'No authorization code returned.'))
            } catch {
              reply(400, 'Bad request.')
            }
          })
        } catch {
          reply(400, 'Bad request.')
        }
      }
      const listen = (srv: Server, port: number, host: string): Promise<number> =>
        new Promise((done, fail) => {
          srv.once('error', fail)
          srv.listen(port, host, () => {
            const addr = srv.address()
            done(typeof addr === 'object' && addr ? addr.port : 0)
          })
        })
      void (async () => {
        try {
          // The same port on both loopback families. IPv6 may be absent; a port busy on one family is retried.
          for (let tries = 0; ; tries++) {
            const v4 = createServer(handle)
            const v6 = createServer(handle)
            servers.push(v4, v6)
            try {
              const port = await listen(v4, 0, '127.0.0.1')
              await listen(v6, port, '::1').catch((e: NodeJS.ErrnoException) => {
                if (e.code !== 'EADDRNOTAVAIL' && e.code !== 'EAFNOSUPPORT') throw e
              })
              redirectUri = `http://localhost:${port}`
              break
            } catch (e) {
              v4.close()
              v6.close()
              if (tries >= 4 || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
            }
          }
          if (ended) return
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
          if (ended) return
          await openExternal(url)
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)))
        }
      })()
    })

  const flow = capture().then(({ code, redirectUri, clientInfo }) =>
    pca.acquireTokenByCode({ code, scopes, redirectUri, codeVerifier: verifier, ...(clientInfo ? { clientInfo } : {}) })
  )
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
