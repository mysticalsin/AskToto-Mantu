import { createHash } from 'node:crypto'
import type { EntraClient, EntraTokenInfo } from '../entra-client'
import type { GraphTokenOutcome } from '../graph-read'

export const FAKE_TENANT = '00000000-0000-4000-8000-000000000001'
export const FAKE_CLIENT = '00000000-0000-4000-8000-000000000002'
export const FAKE_OTHER_TENANT = '00000000-0000-4000-8000-0000000000ff'
export const FAKE_DOMAIN = 'contoso.test'
/** The signed-in Métis session account (fake). */
export const FAKE_SESSION_EMAIL = `alice@${FAKE_DOMAIN}`
export const FAKE_SESSION = { email: FAKE_SESSION_EMAIL, allowedDomain: FAKE_DOMAIN }

/** In-process stand-in for Entra: checks PKCE S256 at redeem time and can be scripted to fail. */
export class FakeEntra implements EntraClient {
  tenantId = FAKE_TENANT
  /** The account the fake "signs in" as (set to another user to model a stranger completing the picker). */
  username = FAKE_SESSION_EMAIL
  lastLoginHint = ''
  removed: string[] = []
  /** Scopes the fake "grants" (names only; sometimes URL-prefixed like Graph does). */
  grant: string[] | null = null
  /** Error thrown on the next redeem/silent call. */
  failNext: Error | null = null
  /** What silent() returns when nothing failed: null = no account. */
  silentResult: EntraTokenInfo | null = null
  calls: string[] = []
  /** Test hook: runs inside redeemCode before the (fake) tokens are cached. */
  /** Test hook: runs inside silent() before its result is returned. */
  beforeSilent: (() => Promise<void>) | null = null
  beforeRedeem: (() => Promise<void>) | null = null
  purged = 0
  private challenge = ''
  private redirect = ''
  private issuedScopes: string[] = []
  lastState = ''

  async authCodeUrl(p: {
    scopes: string[]
    redirectUri: string
    codeChallenge: string
    state: string
    loginHint: string
  }): Promise<string> {
    this.calls.push('authCodeUrl')
    this.lastLoginHint = p.loginHint
    this.challenge = p.codeChallenge
    this.redirect = p.redirectUri
    this.issuedScopes = p.scopes
    this.lastState = p.state
    const q = new URLSearchParams({
      redirect_uri: p.redirectUri,
      state: p.state,
      code_challenge_method: 'S256'
    })
    return `https://fake-entra.invalid/authorize?${q.toString()}`
  }

  async redeemCode(p: {
    code: string
    scopes: string[]
    redirectUri: string
    codeVerifier: string
  }): Promise<EntraTokenInfo> {
    this.calls.push('redeemCode')
    await this.beforeRedeem?.()
    if (this.failNext) {
      const e = this.failNext
      this.failNext = null
      throw e
    }
    const expected = createHash('sha256').update(p.codeVerifier).digest('base64url')
    if (expected !== this.challenge) throw new Error('AADSTS70008 pkce mismatch')
    if (p.redirectUri !== this.redirect) throw new Error('AADSTS50011 redirect mismatch')
    if (p.code !== 'fake-code') throw new Error('AADSTS70000 bad code')
    const info = { tenantId: this.tenantId, grantedScopes: this.grant ?? this.issuedScopes, username: this.username }
    this.silentResult = info
    return info
  }

  async silent(): Promise<EntraTokenInfo | null> {
    this.calls.push('silent')
    await this.beforeSilent?.()
    if (this.failNext) {
      const e = this.failNext
      this.failNext = null
      throw e
    }
    return this.silentResult
  }

  /** The shared sign-in account (kept by disconnect) and any stray accounts removed by it. */
  async removeResearchAccounts(): Promise<void> {
    this.calls.push('removeResearchAccounts')
    if (this.failRemove) throw new Error('cache locked')
    if (this.silentResult && this.silentResult.username.toLowerCase() !== FAKE_SESSION_EMAIL.toLowerCase()) {
      this.silentResult = null
    }
  }

  failRemove = false

  /** What graphToken() returns, and the scopes it was asked for. */
  tokenResult: GraphTokenOutcome = { ok: true, token: 'fake-graph-token' }
  tokenScopes: string[] = []

  async graphToken(scope: string): Promise<GraphTokenOutcome> {
    this.calls.push('graphToken')
    this.tokenScopes.push(scope)
    return this.tokenResult
  }

  async removeAccount(username: string): Promise<void> {
    this.calls.push('removeAccount')
    this.removed.push(username)
    if (this.silentResult?.username.toLowerCase() === username.toLowerCase()) this.silentResult = null
  }

  async purge(allowedTenantId: string): Promise<void> {
    this.calls.push('purge')
    if (this.silentResult && this.silentResult.tenantId.toLowerCase() !== allowedTenantId.toLowerCase()) {
      this.purged++
      this.silentResult = null
    }
  }
}
