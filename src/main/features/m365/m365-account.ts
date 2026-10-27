/**
 * Microsoft 365 account state machine (CAP-30). Incremental consent on the org's existing
 * single-tenant app via loopback auth code + PKCE. Scopes come only from m365Scopes();
 * every Entra failure goes through classifyEntraError. Status objects carry scope NAMES
 * only; tokens stay inside EntraClient.
 */
import { adminConsentUrl } from './admin-consent-url'
import { classifyEntraError, type EntraErrorKind } from './entra-errors'
import type { EntraClient, EntraTokenInfo } from './entra-client'
import { newPkce, newState, startLoopback } from './loopback-pkce'
import { assertAllowedM365Scope, m365Scopes, type M365Source } from './scopes'

export type M365Status =
  | 'not_configured'
  | 'not_connected'
  | 'needs_admin_consent'
  | 'blocked_by_policy'
  | 'expired'
  | 'connected'

export interface M365StatusView {
  status: M365Status
  /** Allowlisted scope names (no URL prefix) actually granted. */
  grantedScopes: string[]
  /** Closed-vocabulary reason, never raw Entra text. */
  error?: EntraErrorKind | 'scope_refused' | 'busy' | 'timeout' | 'cancelled'
  adminConsentUrl?: string
}

export interface M365AccountDeps {
  client: EntraClient
  readConfig: () => { tenantId: string; clientId: string } | null
  /** Admin/org policy gate for the M365 source. */
  policyAllows: () => boolean
  openExternal: (url: string) => Promise<void>
  loopbackTimeoutMs?: number
}

export interface M365Account {
  status(): Promise<M365StatusView>
  connect(sources: Partial<Record<M365Source, boolean>>): Promise<M365StatusView>
}

const STATUS_BY_ERROR: Record<EntraErrorKind, M365Status> = {
  needs_admin_consent: 'needs_admin_consent',
  user_declined: 'not_connected',
  mfa_required: 'not_connected',
  blocked_by_conditional_access: 'blocked_by_policy',
  app_not_in_tenant: 'not_configured',
  expired: 'expired',
  transient: 'not_connected'
}

function names(raw: readonly string[]): string[] {
  const out = new Set<string>()
  for (const s of raw) {
    const bare = s.replace(/^https:\/\/graph\.microsoft\.com\//i, '')
    try {
      assertAllowedM365Scope(bare)
      out.add(bare)
    } catch {
      /* anything outside the allowlist is dropped, never reported */
    }
  }
  return [...out]
}

export function createM365Account(deps: M365AccountDeps): M365Account {
  let connecting = false

  const gate = (): M365StatusView | null => {
    const cfg = deps.readConfig()
    if (!cfg) return { status: 'not_configured', grantedScopes: [] }
    if (!deps.policyAllows()) return { status: 'blocked_by_policy', grantedScopes: [] }
    return null
  }

  /** Returns a blocked view (after purge) when the tenant claim is not the configured tenant. */
  async function tenantGuard(info: EntraTokenInfo, tenantId: string): Promise<M365StatusView | null> {
    if (info.tenantId.toLowerCase() === tenantId.toLowerCase()) return null
    try {
      await deps.client.purge(tenantId)
    } catch {
      /* purge is best-effort; the status is still blocked */
    }
    return { status: 'blocked_by_policy', grantedScopes: [] }
  }

  function failure(e: unknown, extra?: { scopes: string[]; redirectUri: string }): M365StatusView {
    const c = classifyEntraError(e)
    return failureOf(c.kind, extra)
  }

  function failureOf(kind: EntraErrorKind, extra?: { scopes: string[]; redirectUri: string }): M365StatusView {
    const view: M365StatusView = { status: STATUS_BY_ERROR[kind], grantedScopes: [], error: kind }
    const cfg = deps.readConfig()
    if (kind === 'needs_admin_consent' && cfg && extra) {
      try {
        view.adminConsentUrl = adminConsentUrl({
          tenant: cfg.tenantId,
          clientId: cfg.clientId,
          scopes: extra.scopes,
          redirectUri: extra.redirectUri
        })
      } catch {
        /* no URL offered when inputs are not valid */
      }
    }
    return view
  }

  return {
    async status() {
      const blocked = gate()
      if (blocked) return blocked
      const cfg = deps.readConfig()
      if (!cfg) return { status: 'not_configured', grantedScopes: [] }
      try {
        const info = await deps.client.silent(m365Scopes({}))
        if (!info) return { status: 'not_connected', grantedScopes: [] }
        const guard = await tenantGuard(info, cfg.tenantId)
        if (guard) return guard
        return { status: 'connected', grantedScopes: names(info.grantedScopes) }
      } catch (e) {
        return failure(e)
      }
    },

    async connect(sources) {
      let scopes: string[]
      try {
        scopes = m365Scopes(sources)
      } catch {
        return { status: 'blocked_by_policy', grantedScopes: [], error: 'scope_refused' }
      }
      const blocked = gate()
      if (blocked) return blocked
      const cfg = deps.readConfig()
      if (!cfg) return { status: 'not_configured', grantedScopes: [] }
      if (connecting) return { status: 'not_connected', grantedScopes: [], error: 'busy' }
      connecting = true
      let session: Awaited<ReturnType<typeof startLoopback>> | null = null
      try {
        const state = newState()
        const { verifier, challenge } = newPkce()
        try {
          session = await startLoopback({ state, timeoutMs: deps.loopbackTimeoutMs })
        } catch {
          return { status: 'not_connected', grantedScopes: [], error: 'busy' }
        }
        const redirectUri = session.redirectUri
        try {
          const url = await deps.client.authCodeUrl({ scopes, redirectUri, codeChallenge: challenge, state })
          await deps.openExternal(url)
        } catch (e) {
          session.cancel()
          return failure(e, { scopes, redirectUri })
        }
        const got = await session.result
        if (got.kind === 'timeout') return { status: 'not_connected', grantedScopes: [], error: 'timeout' }
        if (got.kind === 'cancelled') return { status: 'not_connected', grantedScopes: [], error: 'cancelled' }
        if (got.kind === 'error') return failure(got.text, { scopes, redirectUri })
        try {
          const info = await deps.client.redeemCode({ code: got.code, scopes, redirectUri, codeVerifier: verifier })
          const guard = await tenantGuard(info, cfg.tenantId)
          if (guard) return guard
          return { status: 'connected', grantedScopes: names(info.grantedScopes) }
        } catch (e) {
          return failure(e, { scopes, redirectUri })
        }
      } finally {
        session?.cancel()
        connecting = false
      }
    }
  }
}
