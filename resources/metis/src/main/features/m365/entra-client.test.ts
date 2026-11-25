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
      return {
        scopes: ['Mail.Read'],
        account: req.account as Acct,
        idTokenClaims: { tid: 'tenant-a' },
        accessToken: 'AT-2'
      }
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
    expect(t.authCodeArgs[0]).toMatchObject({ loginHint: 'alice@contoso.test', responseMode: 'form_post' })
    expect(t.authCodeArgs[0].prompt).toBeUndefined()
  })

  it('redeemCode reports the redeemed username (lower-cased) so the caller can verify it', async () => {
    const t = client([], 'alice@contoso.test')
    const info = await t.client.redeemCode({ code: 'x', scopes: ['User.Read'], redirectUri: 'r', codeVerifier: 'v' })
    expect(info.username).toBe('bob@contoso.test')
    expect(JSON.stringify(info)).not.toContain('AT-1')
  })

  describe('graphToken [REVIEW-S1011-F11-1]', () => {
    const silentFails = (accounts: Acct[], email: string | null, err: unknown) => {
      const t = client(accounts, email)
      t.pca.acquireTokenSilent = async () => {
        throw err
      }
      return t
    }

    it('returns the session account token for the requested scope only', async () => {
      const t = client([acct('stranger@contoso.test'), acct('alice@contoso.test')], 'alice@contoso.test')
      expect(await t.client.graphToken('Mail.Read')).toEqual({ ok: true, token: 'AT-2' })
      expect(t.silentFor).toEqual(['alice@contoso.test'])
    })

    it('classifies through classifyEntraError: AADSTS65001 -> needs_admin_consent', async () => {
      const t = silentFails([acct('alice@contoso.test')], 'alice@contoso.test', new Error('AADSTS65001 consent'))
      expect(await t.client.graphToken('Mail.Read')).toEqual({ ok: false, kind: 'needs_admin_consent' })
    })

    it.each([
      ['AADSTS700082 refresh expired', 'expired'],
      ['invalid_grant', 'expired'],
      ['AADSTS50076 mfa', 'transient'],
      ['socket hang up', 'transient']
    ])('maps %s to %s', async (msg, kind) => {
      const t = silentFails([acct('alice@contoso.test')], 'alice@contoso.test', new Error(msg))
      expect(await t.client.graphToken('Files.Read')).toEqual({ ok: false, kind })
    })

    it('is expired with no session, or when the session account is not cached (never another account)', async () => {
      const none = client([acct('alice@contoso.test')], null)
      expect(await none.client.graphToken('Mail.Read')).toEqual({ ok: false, kind: 'expired' })
      const stranger = client([acct('stranger@contoso.test')], 'alice@contoso.test')
      expect(await stranger.client.graphToken('Mail.Read')).toEqual({ ok: false, kind: 'expired' })
      expect(none.silentFor.concat(stranger.silentFor)).toEqual([])
    })

    it('refuses a scope outside the allowlist without contacting MSAL', async () => {
      const t = client([acct('alice@contoso.test')], 'alice@contoso.test')
      expect(await t.client.graphToken('Mail.Send')).toEqual({ ok: false, kind: 'expired' })
      expect(await t.client.graphToken('Sites.Read.All')).toEqual({ ok: false, kind: 'expired' })
      expect(t.silentFor).toEqual([])
    })

    it('an empty token is expired, never ok', async () => {
      const t = client([acct('alice@contoso.test')], 'alice@contoso.test')
      t.pca.acquireTokenSilent = async (req) => ({ scopes: [], account: req.account, accessToken: '' })
      expect(await t.client.graphToken('Mail.Read')).toEqual({ ok: false, kind: 'expired' })
    })
  })

  it('removeAccount removes only the named account', async () => {
    const t = client([acct('stranger@contoso.test'), acct('alice@contoso.test')], 'alice@contoso.test')
    await t.client.removeAccount('Stranger@contoso.test')
    expect(t.removed).toEqual(['stranger@contoso.test'])
  })
})

describe('removeResearchAccounts keeps the shared sign-in [REVIEW-S1213-S12-3]', () => {
  it('removes stray accounts but never the session account', async () => {
    const t = client([acct('stranger@contoso.test'), acct('alice@contoso.test')], 'alice@contoso.test')
    await t.client.removeResearchAccounts()
    expect(t.removed).toEqual(['stranger@contoso.test'])
  })

  it('with no session it removes every account', async () => {
    const t = client([acct('a@contoso.test'), acct('b@contoso.test')], null)
    await t.client.removeResearchAccounts()
    expect(t.removed.sort()).toEqual(['a@contoso.test', 'b@contoso.test'])
  })

  it('removeAccount("") removes an account cached with an empty username [REVIEW-S1213-F10-a]', async () => {
    const t = client([acct(''), acct('alice@contoso.test')], 'alice@contoso.test')
    await t.client.removeAccount('')
    expect(t.removed).toEqual([''])
  })
})
