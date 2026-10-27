/**
 * The only module in the m365 feature that touches MSAL tokens. Access/refresh/id
 * tokens never leave it: callers get the tenant id claim and granted scope names.
 */
import { makePca, readConfig } from '../../auth'

export interface EntraTokenInfo {
  /** The `tid` claim of the signed-in account ('' when absent). */
  tenantId: string
  /** Scope names as reported by Entra (callers normalise/filter). */
  grantedScopes: string[]
}

export interface EntraClient {
  authCodeUrl(p: { scopes: string[]; redirectUri: string; codeChallenge: string; state: string }): Promise<string>
  redeemCode(p: { code: string; scopes: string[]; redirectUri: string; codeVerifier: string }): Promise<EntraTokenInfo>
  /** null = no cached account. Throws on Entra/MSAL failure (classified by the caller). */
  silent(scopes: string[]): Promise<EntraTokenInfo | null>
  /** Removes cached accounts whose tenant is not `allowedTenantId` (the configured tenant's own account is kept). */
  purge(allowedTenantId: string): Promise<void>
  /** Removes every cached MSAL account (disconnect). Throws on cache failure. */
  removeAll(): Promise<void>
}

/** Production client: the same app registration and encrypted cache as sign-in (auth.ts is unchanged). */
export function createMsalEntraClient(): EntraClient {
  const pca = async () => {
    const cfg = readConfig()
    if (!cfg) throw new Error('not configured')
    return makePca(cfg)
  }
  const info = (r: {
    scopes?: string[]
    idTokenClaims?: object
    account?: { tenantId?: string } | null
  }): EntraTokenInfo => {
    const claims = (r.idTokenClaims ?? {}) as { tid?: unknown }
    const tid = typeof claims.tid === 'string' ? claims.tid : (r.account?.tenantId ?? '')
    return { tenantId: tid, grantedScopes: Array.isArray(r.scopes) ? r.scopes : [] }
  }
  return {
    async authCodeUrl(p) {
      return (await pca()).getAuthCodeUrl({
        scopes: p.scopes,
        redirectUri: p.redirectUri,
        codeChallenge: p.codeChallenge,
        codeChallengeMethod: 'S256',
        state: p.state,
        prompt: 'select_account'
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
      const accounts = await app.getTokenCache().getAllAccounts()
      const account = accounts[0]
      if (!account) return null
      const r = await app.acquireTokenSilent({ account, scopes, forceRefresh: false })
      return r ? info(r) : null
    },
    async removeAll() {
      const cache = (await pca()).getTokenCache()
      for (const a of await cache.getAllAccounts()) await cache.removeAccount(a)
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
