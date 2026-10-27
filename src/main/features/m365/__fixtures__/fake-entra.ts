import { createHash } from 'node:crypto'
import type { EntraClient, EntraTokenInfo } from '../entra-client'

export const FAKE_TENANT = '00000000-0000-4000-8000-000000000001'
export const FAKE_CLIENT = '00000000-0000-4000-8000-000000000002'
export const FAKE_OTHER_TENANT = '00000000-0000-4000-8000-0000000000ff'

/** In-process stand-in for Entra: checks PKCE S256 at redeem time and can be scripted to fail. */
export class FakeEntra implements EntraClient {
  tenantId = FAKE_TENANT
  /** Scopes the fake "grants" (names only; sometimes URL-prefixed like Graph does). */
  grant: string[] | null = null
  /** Error thrown on the next redeem/silent call. */
  failNext: Error | null = null
  /** What silent() returns when nothing failed: null = no account. */
  silentResult: EntraTokenInfo | null = null
  calls: string[] = []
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
  }): Promise<string> {
    this.calls.push('authCodeUrl')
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
    if (this.failNext) {
      const e = this.failNext
      this.failNext = null
      throw e
    }
    const expected = createHash('sha256').update(p.codeVerifier).digest('base64url')
    if (expected !== this.challenge) throw new Error('AADSTS70008 pkce mismatch')
    if (p.redirectUri !== this.redirect) throw new Error('AADSTS50011 redirect mismatch')
    if (p.code !== 'fake-code') throw new Error('AADSTS70000 bad code')
    const info = { tenantId: this.tenantId, grantedScopes: this.grant ?? this.issuedScopes }
    this.silentResult = info
    return info
  }

  async silent(): Promise<EntraTokenInfo | null> {
    this.calls.push('silent')
    if (this.failNext) {
      const e = this.failNext
      this.failNext = null
      throw e
    }
    return this.silentResult
  }

  async removeAll(): Promise<void> {
    this.calls.push('removeAll')
    if (this.failRemove) throw new Error('cache locked')
    this.silentResult = null
  }

  failRemove = false

  async purge(allowedTenantId: string): Promise<void> {
    this.calls.push('purge')
    if (this.silentResult && this.silentResult.tenantId.toLowerCase() !== allowedTenantId.toLowerCase()) {
      this.purged++
      this.silentResult = null
    }
  }
}
