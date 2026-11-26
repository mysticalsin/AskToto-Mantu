/**
 * Desktop VibeApps sign-in without an identity service (docs/design/VIBEAPPS-AUTH.md, revision 2).
 *
 * 1. Open the Métis app URL on VibeApps in a Métis-owned window with its own throwaway browser session. VibeApps sends
 *    the person through the Mantu Microsoft sign-in and back.
 * 2. After every navigation that lands back on the VibeApps origin, ask the platform who is signed in
 *    (`GET <origin>/api/me`) with that window's session.
 * 3. The first answer that says an authenticated person with an allowed e-mail ends the sign-in; the window and its
 *    session are destroyed. Closing the window, the wall's cancel or the timeout end it too.
 *
 * Trust: the identity comes from VibeApps itself over TLS, through a session only this window holds. Nothing a web
 * page or another local process sends can stand in for it. The configuration that names the VibeApps origin is
 * env/admin only (auth-identity-config.ts).
 *
 * No Electron import: auth.ts injects the window (auth-vibeapps-window.ts), so the flow runs under plain Node in tests.
 */
import { identityMeUrl, type IdentityConfig } from './auth-identity-config'

export const VIBEAPPS_SIGN_IN_TIMEOUT_MS = 300_000

export type VibeAppsRefusal = 'domain' | 'invalid'

/** VibeApps answered with a person Métis does not accept. `code` drives the user-facing copy in auth.ts. */
export class VibeAppsSignInRefused extends Error {
  constructor(readonly code: VibeAppsRefusal) {
    super(`VibeApps sign-in refused: ${code}`)
    this.name = 'VibeAppsSignInRefused'
  }
}

export interface VibeAppsIdentity {
  /** VibeApps user id (the Entra object id as far as observed). */
  sub: string
  email: string
  name: string
  /** The configured tenant: VibeApps admits only that tenant and does not report one. */
  tid: string
}

export interface VibeAppsWindow {
  /** GET a URL with the window's own session; JSON body when the response is JSON, else null. */
  fetchJson(url: string): Promise<{ status: number; body: unknown }>
  /** Close the window and erase its session. Safe to call more than once. */
  close(): void
}

export interface VibeAppsSignInDeps {
  openWindow(url: string, hooks: { onNavigated(url: string): void; onClosed(): void }): VibeAppsWindow
  /** Registers the wall's cancel; returns false when the attempt was already cancelled. */
  armCancel: (cancel: () => void) => boolean
  cancelError: () => Error
  timeoutMs?: number
}

const EMAIL_RE = /^[^@\s]{1,256}@[^@\s]{1,253}$/

/**
 * Read `/api/me`. `null` = nobody signed in yet (keep waiting); a refusal = a signed-in person Métis rejects; else the
 * identity. Observed shape: `{ user: { id, email, name, roles, isAuthenticated } }`.
 */
export function parseVibeAppsMe(
  body: unknown,
  cfg: IdentityConfig
): VibeAppsIdentity | { refused: VibeAppsRefusal } | null {
  const user = body && typeof body === 'object' ? (body as { user?: unknown }).user : undefined
  if (!user || typeof user !== 'object') return null
  const u = user as { id?: unknown; email?: unknown; name?: unknown; isAuthenticated?: unknown }
  if (u.isAuthenticated !== true) return null
  const email = typeof u.email === 'string' ? u.email.trim().toLowerCase() : ''
  const sub = typeof u.id === 'string' ? u.id.trim() : ''
  if (!EMAIL_RE.test(email) || !sub || sub.length > 256) return { refused: 'invalid' }
  if (email.split('@')[1] !== cfg.allowedDomain) return { refused: 'domain' }
  const name = typeof u.name === 'string' && u.name.trim() && u.name.length <= 256 ? u.name.trim() : email
  return { sub, email, name, tid: cfg.tenantId }
}

export function runVibeAppsSignIn(cfg: IdentityConfig, deps: VibeAppsSignInDeps): Promise<VibeAppsIdentity> {
  const origin = new URL(cfg.url).origin
  const meUrl = identityMeUrl(cfg)

  return new Promise<VibeAppsIdentity>((resolve, reject) => {
    let finished = false
    let checking = false
    let recheck = false
    let win: VibeAppsWindow | null = null

    const finish = (outcome: { ok: true; value: VibeAppsIdentity } | { ok: false; error: Error }): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      try {
        win?.close()
      } catch {
        /* closing is best-effort; the result stands */
      }
      if (outcome.ok) resolve(outcome.value)
      else reject(outcome.error)
    }

    // One /api/me call at a time; a navigation during a call asks for one more check afterwards.
    const check = async (): Promise<void> => {
      if (finished || !win) return
      if (checking) {
        recheck = true
        return
      }
      checking = true
      try {
        do {
          recheck = false
          const res = await win.fetchJson(meUrl)
          if (finished) return
          if (res.status !== 200) continue
          const me = parseVibeAppsMe(res.body, cfg)
          if (!me) continue
          if ('refused' in me) finish({ ok: false, error: new VibeAppsSignInRefused(me.refused) })
          else finish({ ok: true, value: me })
          return
        } while (recheck && !finished)
      } catch {
        // A failed check (offline, page mid-redirect, timed out) is not an answer.
      } finally {
        checking = false
      }
      // A navigation that arrived while a failed call was pending still deserves its check.
      if (recheck && !finished) void check()
    }

    const timer = setTimeout(
      () => finish({ ok: false, error: new Error('Sign-in timed out.') }),
      deps.timeoutMs ?? VIBEAPPS_SIGN_IN_TIMEOUT_MS
    )
    if (!deps.armCancel(() => finish({ ok: false, error: deps.cancelError() }))) {
      finish({ ok: false, error: deps.cancelError() })
      return
    }
    try {
      win = deps.openWindow(cfg.url, {
        onNavigated: (url) => {
          try {
            if (new URL(url).origin === origin) void check()
          } catch {
            /* not a URL we care about */
          }
        },
        onClosed: () => finish({ ok: false, error: deps.cancelError() })
      })
    } catch (e) {
      finish({ ok: false, error: e instanceof Error ? e : new Error(String(e)) })
    }
  })
}
