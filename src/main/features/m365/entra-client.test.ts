import { describe, expect, it, vi } from 'vitest'

vi.mock('../../auth', () => ({ makePca: vi.fn(), readConfig: vi.fn() }))

import { createMsalEntraClient, type MsalLike } from './entra-client'

type Acct = { username: string; tenantId: string; homeAccountId: string }
const acct = (username: string): Acct => ({ username, tenantId: 'tenant-a', homeAccountId: `home-${username}` })

/** A stub PCA over an in-memory account cache; records every call. */
function stubPca(accounts: Acct[]) {
  const removed: string[] = []
  const silentFor: string[] = []
  const authCodeArgs: Array<Record<string, unknown>> = []
  const pca: MsalLike = {
    getAuthCodeUrl: async (req) => {
      authCodeArgs.push(req as Record<string, unknown>)
      return 'https://login.invalid/authorize'
    },
    acquireTokenByCode: async () => ({
      scopes: ['User.Read'],
      account: acct('bob@contoso.test'),
      idTokenClaims: { tid: 'tenant-a' },
      accessToken: 'AT-1'
    }),
    acquireTokenSilent: async (req) => {
      silentFor.push((req.account as Acct).username)
      return { scopes: ['Mail.Read'], account: req.account as Acct, idTokenClaims: { tid: 'tenant-a' }, accessToken: 'AT-2' }
    },
    getTokenCache: () => ({
      getAllAccounts: async () => accounts.filter((a) => !removed.includes(a.username)),
      removeAccount: async (a: { username: string }) => void removed.push(a.username)
    })
  }
  return { pca, removed, silentFor, authCodeArgs }
}

const client = (accounts: Acct[], email: string | null) => {
  const stub = stubPca(accounts)
  return { ...stub, client: createMsalEntraClient({ sessionEmail: () => email, pca: async () => stub.pca }) }
}

describe('production Entra client is bound to the session account [REVIEW-S1011-F10-1]', () => {
  it('silent() with two cached accounts picks the session one, never accounts[0]', async () => {
    const t = client([acct('stranger@contoso.test'), acct('alice@contoso.test')], 'alice@contoso.test')
    const info = await t.client.silent(['Mail.Read'])
    expect(t.silentFor).toEqual(['alice@contoso.test'])
    expect(info).toMatchObject({ username: 'alice@contoso.test', tenantId: 'tenant-a' })
  })

  it('matches case-insensitively', async () => {
    const t = client([acct('Alice@Contoso.Test')], 'ALICE@contoso.test')
    expect(await t.client.silent(['User.Read'])).toMatchObject({ username: 'alice@contoso.test' })
  })

  it('returns null (and acquires nothing) when the session account is not cached, or there is no session', async () => {
    const stranger = client([acct('stranger@contoso.test')], 'alice@contoso.test')
    expect(await stranger.client.silent(['User.Read'])).toBeNull()
    expect(stranger.silentFor).toEqual([])
    const none = client([acct('alice@contoso.test')], null)
    expect(await none.client.silent(['User.Read'])).toBeNull()
    expect(none.silentFor).toEqual([])
  })

  it('hints the sign-in and does not force the account picker', async () => {
    const t = client([], 'alice@contoso.test')
    await t.client.authCodeUrl({
      scopes: ['User.Read'],
      redirectUri: 'http://127.0.0.1:1',
      codeChallenge: 'c',
      state: 's',
      loginHint: 'alice@contoso.test'
    })
    expect(t.authCodeArgs[0]).toMatchObject({ loginHint: 'alice@contoso.test' })
    expect(t.authCodeArgs[0].prompt).toBeUndefined()
  })

  it('redeemCode reports the redeemed username (lower-cased) so the caller can verify it', async () => {
    const t = client([], 'alice@contoso.test')
    const info = await t.client.redeemCode({ code: 'x', scopes: ['User.Read'], redirectUri: 'r', codeVerifier: 'v' })
    expect(info.username).toBe('bob@contoso.test')
    expect(JSON.stringify(info)).not.toContain('AT-1')
  })

  it('removeAccount removes only the named account', async () => {
    const t = client([acct('stranger@contoso.test'), acct('alice@contoso.test')], 'alice@contoso.test')
    await t.client.removeAccount('Stranger@contoso.test')
    expect(t.removed).toEqual(['stranger@contoso.test'])
  })
})
