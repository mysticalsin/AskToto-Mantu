/**
 * Desktop half of the VibeApps sign-in (docs/design/VIBEAPPS-AUTH.md §4.4).
 *
 * 1. Generate a PKCE verifier and a state nonce, listen on 127.0.0.1 on a free port.
 * 2. Open `<identity url>/auth/desktop/start?state&challenge&port` in the system browser. VibeApps signs the person
 *    in; the identity service shows the account and, on the person's click, posts `state`, the session token and an
 *    enrolment token to `http://127.0.0.1:<port>/callback`.
 * 3. Accept exactly one callback with our state and a session token that verifies: pinned key, issuer, audience,
 *    expiry, tenant, domain, trust, and bound to our verifier. Nothing else ends the wait except timeout or cancel.
 *
 * No Electron import: auth.ts passes in what opens the browser and arms the cancel, so this runs under plain Node in
 * tests. The tokens never reach a log.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import {
  METIS_AUDIENCE_DESKTOP,
  base64urlEncode,
  pkceChallenge,
  verifyMetisIdentityToken,
  type MetisIdentityClaims,
  type MetisIdentityFailCode
} from '@shared/metis-identity-token'
import { identityStartUrl, type IdentityConfig } from './auth-identity-config'

export const VIBEAPPS_SIGN_IN_TIMEOUT_MS = 300_000
const MAX_CALLBACK_BYTES = 32 * 1024

/** A sign-in the identity service answered but Métis refused. `code` drives the user-facing copy in auth.ts. */
export class VibeAppsSignInRefused extends Error {
  constructor(readonly code: MetisIdentityFailCode) {
    super(`VibeApps sign-in refused: ${code}`)
    this.name = 'VibeAppsSignInRefused'
  }
}

export interface VibeAppsSignInResult {
  claims: MetisIdentityClaims
  /** The short-lived Operator enrolment token, when the service sent one, with the verifier it is bound to. */
  enrollment: { token: string; pkceVerifier: string } | null
}

export interface VibeAppsSignInDeps {
  openExternal: (url: string) => Promise<void>
  /** Registers the wall's cancel; returns false when the attempt was already cancelled. */
  armCancel: (cancel: () => void) => boolean
  cancelError: () => Error
  now?: () => number
  timeoutMs?: number
  /** Called on a callback that carries the wrong state (audit hook). */
  onStateMismatch?: () => void
}

function page(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'Referrer-Policy': 'no-referrer'
  })
  res.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Métis</title></head><body style="font-family:system-ui;background:#1a0033;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>Métis</h2><p>${message}</p></div></body></html>`
  )
}

function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  return new Promise((resolve) => {
    const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    if (type !== 'application/x-www-form-urlencoded') {
      req.resume()
      resolve(null)
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    req.on('data', (chunk: Buffer) => {
      if (done) return
      size += chunk.length
      if (size > MAX_CALLBACK_BYTES) {
        done = true
        resolve(null)
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
    })
    req.on('error', () => {
      if (done) return
      done = true
      resolve(null)
    })
  })
}

export async function runVibeAppsSignIn(cfg: IdentityConfig, deps: VibeAppsSignInDeps): Promise<VibeAppsSignInResult> {
  const now = deps.now ?? Date.now
  const verifier = base64urlEncode(randomBytes(32))
  const challenge = await pkceChallenge(verifier)
  const state = base64urlEncode(randomBytes(24))

  return new Promise<VibeAppsSignInResult>((resolve, reject) => {
    let finished = false
    const server = createServer((req, res) => {
      void handle(req, res)
    })

    const finish = (outcome: { ok: true; value: VibeAppsSignInResult } | { ok: false; error: Error }): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      server.close()
      if (outcome.ok) resolve(outcome.value)
      else reject(outcome.error)
    }

    async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
      const path = new URL(req.url || '/', 'http://127.0.0.1').pathname
      // Stray hits (favicon, port probes, a GET of the callback) never end the wait.
      if (req.method !== 'POST' || path !== '/callback') {
        req.resume()
        res.writeHead(404, { 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      const form = await readForm(req)
      if (!form || form.get('state') !== state) {
        deps.onStateMismatch?.()
        page(res, 400, 'This sign-in does not match the one Métis started. Start again from Métis.')
        return
      }
      if (finished) {
        page(res, 409, 'This sign-in has already finished.')
        return
      }
      const token = form.get('token') ?? ''
      const verified = await verifyMetisIdentityToken(token, {
        publicKeys: cfg.publicKeys,
        issuers: [cfg.issuer],
        audience: METIS_AUDIENCE_DESKTOP,
        domains: [cfg.allowedDomain],
        tenantId: cfg.tenantId,
        allowUnverified: cfg.allowUnverified,
        now: now(),
        pkceVerifier: verifier
      })
      if (!verified.ok) {
        page(res, 403, 'Métis could not accept this sign-in. Return to Métis for details.')
        finish({ ok: false, error: new VibeAppsSignInRefused(verified.code) })
        return
      }
      const { ok: _ok, ...claims } = verified
      const enrollmentToken = form.get('enrollment')
      page(res, 200, 'Signed in. You can close this window and return to Métis.')
      finish({
        ok: true,
        value: {
          claims,
          enrollment: enrollmentToken ? { token: enrollmentToken, pkceVerifier: verifier } : null
        }
      })
    }

    server.on('error', (e) => finish({ ok: false, error: e instanceof Error ? e : new Error(String(e)) }))
    const timer = setTimeout(
      () => finish({ ok: false, error: new Error('Sign-in timed out.') }),
      deps.timeoutMs ?? VIBEAPPS_SIGN_IN_TIMEOUT_MS
    )
    if (!deps.armCancel(() => finish({ ok: false, error: deps.cancelError() }))) {
      finish({ ok: false, error: deps.cancelError() })
      return
    }
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      deps.openExternal(identityStartUrl(cfg, { state, challenge, port })).catch((e: unknown) => {
        finish({ ok: false, error: e instanceof Error ? e : new Error(String(e)) })
      })
    })
  })
}

// ─── Enrolment hand-off ──────────────────────────────────────────────────────
// The enrolment token is single use and valid ten minutes. It is kept in memory only, never persisted, and handed to
// the Operator enrolment runtime once, with the verifier Operator checks it against.

const ENROLLMENT_USABLE_MS = 9 * 60 * 1000

let pendingEnrollment: { token: string; pkceVerifier: string; email: string; receivedAt: number } | null = null

export function keepEnrollmentHandOff(
  enrollment: { token: string; pkceVerifier: string } | null,
  email: string,
  now = Date.now()
): void {
  pendingEnrollment = enrollment ? { ...enrollment, email, receivedAt: now } : null
}

/** The pending enrolment token for `email`, at most once, and only while still fresh. */
export function takeEnrollmentHandOff(
  email: string,
  now = Date.now()
): { token: string; pkceVerifier: string } | null {
  const pending = pendingEnrollment
  if (!pending) return null
  if (pending.email !== email.toLowerCase() || now - pending.receivedAt > ENROLLMENT_USABLE_MS) {
    pendingEnrollment = null
    return null
  }
  pendingEnrollment = null
  return { token: pending.token, pkceVerifier: pending.pkceVerifier }
}

export function clearEnrollmentHandOff(): void {
  pendingEnrollment = null
}
