/**
 * Microsoft 365 account state machine (CAP-30). Incremental consent on the org's existing
 * single-tenant app via loopback auth code + PKCE. Scopes come only from m365Scopes();
 * every Entra failure goes through classifyEntraError. Status objects carry scope NAMES
 * only; tokens stay inside EntraClient.
 */
import { getSettings } from '../../store'
import { adminConsentUrl } from './admin-consent-url'
import { classifyEntraError, type EntraErrorKind } from './entra-errors'
import type { EntraClient, EntraTokenInfo } from './entra-client'
import { newPkce, newState, startLoopback } from './loopback-pkce'
import type { M365StateStore } from './m365-state-store'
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
  error?: EntraErrorKind | 'scope_refused' | 'busy' | 'timeout' | 'cancelled' | 'account_mismatch' | 'disconnect_failed'
  adminConsentUrl?: string
}

export interface M365AccountDeps {
  client: EntraClient
  readConfig: () => { tenantId: string; clientId: string } | null
  /**
   * The signed-in Métis session (e-mail and the configured allowed domain), or null when nobody is signed in.
   * The M365 account must be this account: any other account is refused and removed from the cache.
   */
  sessionAccount: () => { email: string; allowedDomain: string } | null
  /** Admin/org policy gate for the M365 source. */
  policyAllows: () => boolean
  openExternal: (url: string) => Promise<void>
  loopbackTimeoutMs?: number
  /** Local {connected, grantedScopes, updatedAt} file. Optional so the state machine runs without disk in tests. */
  state?: M365StateStore
  /** Content-free audit line (closed vocabulary, never a token, account or tenant id). */
  audit?: (event: 'm365.consent', detail: { outcome: string }) => void
}

export interface M365Account {
  status(): Promise<M365StatusView>
  connect(sources: Partial<Record<M365Source, boolean>>): Promise<M365StatusView>
  /** Removes the MSAL account and the state file, and audits m365.consent outcome=disconnected. */
  disconnect(): Promise<M365StatusView>
  /** Owner sign-out: clears the local research state (msal-cache.bin goes with the credential cleanup). */
  onSignedOut(): Promise<void>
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
  /** Bumped by sign-out and disconnect: a Connect that began earlier must not write tokens or state afterwards. */
  let generation = 0
  let pending: { cancel: () => void } | null = null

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

  /**
   * The account Entra returned must be the signed-in Métis session account AND inside the allowed domain (sign-in
   * enforces both; a stray or B2B-guest account in the shared cache must never be read as the owner). Otherwise that
   * account is removed from the cache and the view is blocked.
   */
  async function identityGuard(
    info: EntraTokenInfo,
    session: { email: string; allowedDomain: string }
  ): Promise<M365StatusView | null> {
    const name = info.username.toLowerCase()
    const domain = session.allowedDomain.trim().toLowerCase()
    if (name && name === session.email.trim().toLowerCase() && domain && name.endsWith(`@${domain}`)) return null
    try {
      await deps.client.removeAccount(name) // '' removes an account cached without a username
    } catch {
      /* removal is best-effort; the view is still blocked and nothing was recorded */
    }
    return { status: 'blocked_by_policy', grantedScopes: [], error: 'account_mismatch' }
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

  function invalidateConnect(): void {
    generation += 1
    pending?.cancel()
  }

  const clearState = async (): Promise<void> => {
    try {
      await deps.state?.clear()
    } catch {
      /* the eraser removes the file again; never block on it */
    }
  }
  const recordConnected = async (granted: string[]): Promise<void> => {
    try {
      await deps.state?.write(granted)
    } catch {
      /* state is a convenience mirror; the MSAL cache stays the source of truth */
    }
  }

  return {
    async status() {
      try {
        if (getSettings().microsoftAuth === 'skipped') return { status: 'not_connected', grantedScopes: [] }
      } catch {
        /* Unit tests build this account without the Electron settings store. */
      }
      const blocked = gate()
      if (blocked) return blocked
      const cfg = deps.readConfig()
      if (!cfg) return { status: 'not_configured', grantedScopes: [] }
      const session = deps.sessionAccount()
      if (!session) {
        await clearState()
        return { status: 'not_connected', grantedScopes: [] }
      }
      const gen = generation
      // The shared sign-in account stays cached after Disconnect, so "connected" needs the local owner marker.
      if (deps.state && !(await deps.state.read()).connected) return { status: 'not_connected', grantedScopes: [] }
      try {
        const info = await deps.client.silent(m365Scopes({}))
        // Disconnect or sign-out ran while this probe was in flight: report and write nothing.
        if (gen !== generation) return { status: 'not_connected', grantedScopes: [] }
        if (!info) {
          await clearState()
          return { status: 'not_connected', grantedScopes: [] }
        }
        const guard = (await tenantGuard(info, cfg.tenantId)) ?? (await identityGuard(info, session))
        if (guard) {
          await clearState()
          return guard
        }
        const granted = names(info.grantedScopes)
        await recordConnected(granted)
        return { status: 'connected', grantedScopes: granted }
      } catch (e) {
        return failure(e)
      }
    },

    async disconnect() {
      invalidateConnect()
      let outcome = 'disconnected'
      try {
        await deps.client.removeResearchAccounts()
      } catch {
        outcome = 'disconnect_cache_failed'
      }
      // Honest status: when the cache could not be cleaned the local marker stays, so the owner is not told they are disconnected.
      if (outcome === 'disconnected') await clearState()
      try {
        deps.audit?.('m365.consent', { outcome })
      } catch {
        /* audit must not undo the erasure */
      }
      if (outcome !== 'disconnected') return { status: 'connected', grantedScopes: [], error: 'disconnect_failed' }
      return { status: 'not_connected', grantedScopes: [] }
    },

    async onSignedOut() {
      invalidateConnect()
      await clearState()
    },

    async connect(sources) {
      try {
        if (getSettings().microsoftAuth === 'skipped') return { status: 'not_connected', grantedScopes: [] }
      } catch {
        /* Unit tests build this account without the Electron settings store. */
      }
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
      const owner = deps.sessionAccount()
      if (!owner) return { status: 'blocked_by_policy', grantedScopes: [], error: 'account_mismatch' }
      if (connecting) return { status: 'not_connected', grantedScopes: [], error: 'busy' }
      connecting = true
      const myGeneration = generation
      let session: Awaited<ReturnType<typeof startLoopback>> | null = null
      try {
        const state = newState()
        const { verifier, challenge } = newPkce()
        try {
          session = await startLoopback({ state, timeoutMs: deps.loopbackTimeoutMs })
        } catch {
          return { status: 'not_connected', grantedScopes: [], error: 'busy' }
        }
        pending = session
        const redirectUri = session.redirectUri
        try {
          const url = await deps.client.authCodeUrl({
            scopes,
            redirectUri,
            codeChallenge: challenge,
            state,
            loginHint: owner.email
          })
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
          // Sign-out or disconnect (or a different session) while the code was being redeemed: the cache plugin has
          // just written tokens, so remove them again and record nothing.
          const now = deps.sessionAccount()
          if (
            generation !== myGeneration ||
            !now ||
            now.email.trim().toLowerCase() !== owner.email.trim().toLowerCase()
          ) {
            try {
              await deps.client.removeAccount(info.username.toLowerCase())
            } catch {
              /* best effort; the sign-out credential clearer also removes the cache file */
            }
            await clearState()
            return { status: 'not_connected', grantedScopes: [], error: 'cancelled' }
          }
          const guard = (await tenantGuard(info, cfg.tenantId)) ?? (await identityGuard(info, owner))
          if (guard) {
            await clearState()
            return guard
          }
          const granted = names(info.grantedScopes)
          await recordConnected(granted)
          return { status: 'connected', grantedScopes: granted }
        } catch (e) {
          return failure(e, { scopes, redirectUri })
        }
      } finally {
        session?.cancel()
        if (pending === session) pending = null
        connecting = false
      }
    }
  }
}
