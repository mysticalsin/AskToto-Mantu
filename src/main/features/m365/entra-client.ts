/**
 * The only module in the m365 feature that touches MSAL tokens. Access/refresh/id
 * tokens never leave it: callers get the tenant id claim and granted scope names.
 */
import { isEntraResourceScope } from '@shared/custom-mcp'
import { makePca, readConfig } from '../../auth'
import { classifyEntraError } from './entra-errors'
import type { GraphTokenOutcome } from './graph-read'
import { assertAllowedM365Scope } from './scopes'

export interface EntraTokenInfo {
  /** The `tid` claim of the signed-in account ('' when absent). */
  tenantId: string
  /** Scope names as reported by Entra (callers normalise/filter). */
  grantedScopes: string[]
  /** Lower-cased username (UPN) of the account the result is for ('' when absent). Compared to the Métis session. */
  username: string
}

export interface EntraClient {
  /** `loginHint` is the Métis session e-mail: the sign-in is pre-bound to it and the account picker is not forced. */
  authCodeUrl(p: {
    scopes: string[]
    redirectUri: string
    codeChallenge: string
    state: string
    loginHint: string
  }): Promise<string>
  redeemCode(p: { code: string; scopes: string[]; redirectUri: string; codeVerifier: string }): Promise<EntraTokenInfo>
  /** The SESSION account only (never accounts[0]). null = it is not cached. Throws on Entra/MSAL failure. */
  silent(scopes: string[]): Promise<EntraTokenInfo | null>
  /**
   * An access token for ONE allowlisted scope, for the SESSION account only. The token goes to the Graph reader the
   * owning module builds (`bootstrapM365`) and nowhere else. Failures are classified (`classifyEntraError`): admin
   * consent and expiry keep their kind, everything else is `transient`; no session/account/token is `expired`.
   */
  graphToken(scope: string): Promise<GraphTokenOutcome>
  /** Removes the cached account(s) with this username (an account that is not the session account). */
  removeAccount(username: string): Promise<void>
  /** Removes cached accounts whose tenant is not `allowedTenantId` (the configured tenant's own account is kept). */
  purge(allowedTenantId: string): Promise<void>
  /**
   * Disconnect: removes every cached account EXCEPT the Métis session account, whose entry is the shared sign-in
   * (calendar and Graph reads depend on it). The research source itself is switched off by the local state marker.
   * Throws on cache failure.
   */
  removeResearchAccounts(): Promise<void>
}

/** Structurally the custom MCP `EntraTokenOutcome` (kept local: features do not import each other's internals). */
export type EntraResourceOutcome =
  | { ok: true; token: string }
  | { ok: false; kind: 'interaction_required' | 'expired' | 'needs_admin_consent' | 'transient' }

export interface EntraResourceTokens {
  /**
   * A bearer for ONE delegated resource scope (custom MCP, F1-checked by the caller too), minted silently per call from
   * the SESSION account only. Fails closed (`interaction_required`) when the session, tenant, allowed domain or the
   * returned account differs. The token is returned to the caller's request and never stored or logged here.
   */
  resourceToken(scope: string): Promise<EntraResourceOutcome>
}

interface MsalAccount {
  username: string
  tenantId?: string
  homeAccountId?: string
}

interface MsalResult {
  scopes?: string[]
  idTokenClaims?: object
  account?: MsalAccount | null
  accessToken?: string
}

/** The slice of MSAL's PublicClientApplication this client uses (so a test can stub it). */
export interface MsalLike {
  getAuthCodeUrl(req: Record<string, unknown>): Promise<string>
  acquireTokenByCode(req: Record<string, unknown>): Promise<MsalResult>
  acquireTokenSilent(req: { account: MsalAccount; scopes: string[]; forceRefresh: boolean }): Promise<MsalResult | null>
  getTokenCache(): {
    getAllAccounts(): Promise<MsalAccount[]>
    removeAccount(account: MsalAccount): Promise<void>
  }
}

export interface EntraClientDeps {
  /** The signed-in Métis session e-mail (auth.ts), or null. The M365 account is bound to it, never to accounts[0]. */
  sessionEmail: () => string | null
  /** Test seam; production builds the MSAL app from the managed config. */
  pca?: () => Promise<MsalLike>
  /** Test seam; production reads the organisation's tenant and allowed domain from the managed config. */
  binding?: () => EntraBinding | null
}

/** What a resource token must match: the organisation's tenant and the sign-in's allowed e-mail domain. */
export interface EntraBinding {
  tenantId: string
  allowedDomain: string
}

/** Production client: the same app registration and encrypted cache as sign-in (auth.ts is unchanged). */
export function createMsalEntraClient(deps: EntraClientDeps): EntraClient & EntraResourceTokens {
  const pca =
    deps.pca ??
    (async (): Promise<MsalLike> => {
      const cfg = readConfig()
      if (!cfg) throw new Error('not configured')
      return (await makePca(cfg)) as unknown as MsalLike
    })
  const info = (r: MsalResult): EntraTokenInfo => {
    const claims = (r.idTokenClaims ?? {}) as { tid?: unknown; preferred_username?: unknown }
    const tid = typeof claims.tid === 'string' ? claims.tid : (r.account?.tenantId ?? '')
    const name = r.account?.username ?? (typeof claims.preferred_username === 'string' ? claims.preferred_username : '')
    return {
      tenantId: tid,
      grantedScopes: Array.isArray(r.scopes) ? r.scopes : [],
      username: name.toLowerCase()
    }
  }
  const binding = deps.binding ?? ((): EntraBinding | null => readConfig() ?? null)
  const refused: EntraResourceOutcome = { ok: false, kind: 'interaction_required' }
  /** The cached account for the Métis session (case-insensitive), as auth.ts does; null when there is none. */
  const sessionAccount = async (app: MsalLike): Promise<MsalAccount | null> => {
    const email = deps.sessionEmail()?.trim().toLowerCase()
    if (!email) return null
    const accounts = await app.getTokenCache().getAllAccounts()
    return accounts.find((a) => (a.username || '').toLowerCase() === email) ?? null
  }
  return {
    async authCodeUrl(p) {
      return (await pca()).getAuthCodeUrl({
        scopes: p.scopes,
        redirectUri: p.redirectUri,
        codeChallenge: p.codeChallenge,
        codeChallengeMethod: 'S256',
        state: p.state,
        loginHint: p.loginHint
      })
    },
    async redeemCode(p) {
      const r = await (await pca()).acquireTokenByCode({
        code: p.code,
        scopes: p.scopes,
        redirectUri: p.redirectUri,
        codeVerifier: p.codeVerifier
      })
      return info(r)
    },
    async silent(scopes) {
      const app = await pca()
      // Bound to the validated session account, NOT accounts[0] (same rule as auth.ts getGraphTokenOutcome).
      const account = await sessionAccount(app)
      if (!account) return null
      const r = await app.acquireTokenSilent({ account, scopes, forceRefresh: false })
      return r ? info(r) : null
    },
    async graphToken(scope) {
      try {
        assertAllowedM365Scope(scope)
      } catch {
        return { ok: false, kind: 'expired' } // a scope outside the allowlist is never requested
      }
      try {
        const app = await pca()
        const account = await sessionAccount(app)
        if (!account) return { ok: false, kind: 'expired' }
        const r = await app.acquireTokenSilent({ account, scopes: [scope], forceRefresh: false })
        return r?.accessToken ? { ok: true, token: r.accessToken } : { ok: false, kind: 'expired' }
      } catch (e) {
        const kind = classifyEntraError(e).kind
        return { ok: false, kind: kind === 'needs_admin_consent' || kind === 'expired' ? kind : 'transient' }
      }
    },
    async resourceToken(scope) {
      // Never ask Entra for anything but a delegated single-resource scope (no Graph, SharePoint, Azure, .All, .default).
      if (!isEntraResourceScope(scope)) return refused
      const email = deps.sessionEmail()?.trim().toLowerCase()
      if (!email) return refused
      const bound = binding()
      if (!bound?.tenantId || !bound.allowedDomain) return refused
      if (!email.endsWith(`@${bound.allowedDomain.trim().toLowerCase()}`)) return refused
      const tenant = bound.tenantId.toLowerCase()
      try {
        const app = await pca()
        const account = await sessionAccount(app)
        if (!account) return refused
        if (account.tenantId && account.tenantId.toLowerCase() !== tenant) return refused
        const r = await app.acquireTokenSilent({ account, scopes: [scope], forceRefresh: false })
        if (!r) return refused
        // The result must be for the same session account and tenant; any difference is never used.
        const got = info(r)
        if (got.username !== email || got.tenantId.toLowerCase() !== tenant) return refused
        return r.accessToken ? { ok: true, token: r.accessToken } : { ok: false, kind: 'expired' }
      } catch (e) {
        const kind = classifyEntraError(e).kind
        return { ok: false, kind: kind === 'needs_admin_consent' || kind === 'expired' ? kind : 'transient' }
      }
    },
    async removeAccount(username) {
      const cache = (await pca()).getTokenCache()
      const name = username.toLowerCase()
      for (const a of await cache.getAllAccounts()) {
        if ((a.username || '').toLowerCase() === name) await cache.removeAccount(a)
      }
    },
    async removeResearchAccounts() {
      const app = await pca()
      const keep = await sessionAccount(app)
      const cache = app.getTokenCache()
      for (const a of await cache.getAllAccounts()) {
        const isSession = keep !== null && (a.homeAccountId ?? a.username) === (keep.homeAccountId ?? keep.username)
        if (!isSession) await cache.removeAccount(a)
      }
    },
    async purge(allowedTenantId) {
      const app = await pca()
      const cache = app.getTokenCache()
      for (const a of await cache.getAllAccounts()) {
        if ((a.tenantId ?? '').toLowerCase() !== allowedTenantId.toLowerCase()) await cache.removeAccount(a)
      }
    }
  }
}
