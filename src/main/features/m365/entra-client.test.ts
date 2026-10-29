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
    expect(t.authCodeArgs[0]).toMatchObject({ loginHint: 'alice@contoso.test' })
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

describe('resourceToken: a resource-scoped bearer for custom MCP, session account only [FEATURE-MATRIX G/R7]', () => {
  const SCOPE = 'api://00000000-0000-4000-8000-000000000001/Mcp.Read'
  type Binding = { tenantId: string; allowedDomain: string } | null
  const make = (accounts: Acct[], email: string | null, binding: Binding) => {
    const stub = stubPca(accounts)
    const c = createMsalEntraClient({
      sessionEmail: () => email,
      binding: () => binding,
      pca: async () => stub.pca
    })
    return { ...stub, client: c }
  }
  const GOOD = { tenantId: 'tenant-a', allowedDomain: 'contoso.test' }

  it('returns the session account token for exactly the requested scope', async () => {
    const t = make([acct('stranger@contoso.test'), acct('alice@contoso.test')], 'alice@contoso.test', GOOD)
    expect(await t.client.resourceToken(SCOPE)).toEqual({ ok: true, token: 'AT-2' })
    expect(t.silentFor).toEqual(['alice@contoso.test'])
  })

  it('refuses Microsoft-owned, .All, .default and bare scopes without contacting MSAL', async () => {
    const t = make([acct('alice@contoso.test')], 'alice@contoso.test', GOOD)
    for (const s of [
      'https://graph.microsoft.com/Mail.Read',
      'https://contoso.sharepoint.com/Sites.Read',
      'https://management.azure.com/user_impersonation',
      'api://00000000-0000-4000-8000-000000000001/.default',
      'api://00000000-0000-4000-8000-000000000001/Files.Read.All',
      'Mail.Read'
    ]) {
      expect((await t.client.resourceToken(s)).ok).toBe(false)
    }
    expect(t.silentFor).toEqual([])
  })

  it('fails closed with no session, no cached session account, no config or a domain outside the allowed one', async () => {
    const cases: Array<[Acct[], string | null, Binding]> = [
      [[acct('alice@contoso.test')], null, GOOD],
      [[acct('stranger@contoso.test')], 'alice@contoso.test', GOOD],
      [[acct('alice@contoso.test')], 'alice@contoso.test', null],
      [[acct('alice@other.test')], 'alice@other.test', GOOD],
      [[acct('alice@contoso.test.evil.test')], 'alice@contoso.test.evil.test', GOOD]
    ]
    for (const [accounts, email, binding] of cases) {
      const t = make(accounts, email, binding)
      const out = await t.client.resourceToken(SCOPE)
      expect(out).toEqual({ ok: false, kind: 'interaction_required' })
      expect(t.silentFor).toEqual([])
    }
  })

  it('fails closed when the tenant differs (cached account or the token result)', async () => {
    const wrongCached = make([acct('alice@contoso.test')], 'alice@contoso.test', { ...GOOD, tenantId: 'tenant-b' })
    expect(await wrongCached.client.resourceToken(SCOPE)).toEqual({ ok: false, kind: 'interaction_required' })

    const wrongResult = make([acct('alice@contoso.test')], 'alice@contoso.test', GOOD)
    wrongResult.pca.acquireTokenSilent = async (req) => ({
      scopes: [],
      account: { ...(req.account as Acct), tenantId: 'tenant-b' },
      idTokenClaims: { tid: 'tenant-b' },
      accessToken: 'AT-LEAK'
    })
    const out = await wrongResult.client.resourceToken(SCOPE)
    expect(out).toEqual({ ok: false, kind: 'interaction_required' })
    expect(JSON.stringify(out)).not.toContain('AT-LEAK')
  })

  it('fails closed when the token result is for a different account than the session', async () => {
    const t = make([acct('alice@contoso.test')], 'alice@contoso.test', GOOD)
    t.pca.acquireTokenSilent = async () => ({
      scopes: [],
      account: acct('bob@contoso.test'),
      idTokenClaims: { tid: 'tenant-a' },
      accessToken: 'AT-LEAK'
    })
    expect(await t.client.resourceToken(SCOPE)).toEqual({ ok: false, kind: 'interaction_required' })
  })

  it.each([
    ['AADSTS65001 consent', 'needs_admin_consent'],
    ['invalid_grant', 'expired'],
    ['socket hang up', 'transient']
  ])('classifies a failure (%s) to %s and carries no text', async (msg, kind) => {
    const t = make([acct('alice@contoso.test')], 'alice@contoso.test', GOOD)
    t.pca.acquireTokenSilent = async () => {
      throw new Error(`${msg} AT-LEAK`)
    }
    const out = await t.client.resourceToken(SCOPE)
    expect(out).toEqual({ ok: false, kind })
  })

  it('an empty token is expired, never ok', async () => {
    const t = make([acct('alice@contoso.test')], 'alice@contoso.test', GOOD)
    t.pca.acquireTokenSilent = async (req) => ({
      scopes: [],
      account: req.account,
      idTokenClaims: { tid: 'tenant-a' },
      accessToken: ''
    })
    expect(await t.client.resourceToken(SCOPE)).toEqual({ ok: false, kind: 'expired' })
  })

  it('never forces a refresh or an interactive prompt (silent, per call)', async () => {
    const t = make([acct('alice@contoso.test')], 'alice@contoso.test', GOOD)
    const seen: Array<{ forceRefresh: boolean; scopes: string[] }> = []
    const original = t.pca.acquireTokenSilent
    t.pca.acquireTokenSilent = async (req) => {
      seen.push({ forceRefresh: req.forceRefresh, scopes: req.scopes })
      return original(req)
    }
    await t.client.resourceToken(SCOPE)
    await t.client.resourceToken(SCOPE)
    expect(seen).toEqual([
      { forceRefresh: false, scopes: [SCOPE] },
      { forceRefresh: false, scopes: [SCOPE] }
    ])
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
