import { afterEach, describe, expect, it } from 'vitest'
import {
  FAKE_CLIENT,
  FAKE_OTHER_TENANT,
  FAKE_SESSION,
  FAKE_SESSION_EMAIL,
  FAKE_TENANT,
  FakeEntra
} from './__fixtures__/fake-entra'
import { createM365Account, type M365Account } from './m365-account'

const cfg = { tenantId: FAKE_TENANT, clientId: FAKE_CLIENT }
let session: { email: string; allowedDomain: string } | null = FAKE_SESSION
let entra: FakeEntra
let policyOk = true
let config: typeof cfg | null = cfg
let opened: string[] = []
let browserCode = 'fake-code'
let browserExtra = ''
let account: M365Account

/** The "browser": reads redirect_uri/state out of the authorize URL and form_posts the answer to the redirect. */
async function fakeBrowser(url: string): Promise<void> {
  const u = new URL(url)
  opened.push(url)
  const redirect = u.searchParams.get('redirect_uri') as string
  const state = u.searchParams.get('state')
  const q = browserExtra || `code=${browserCode}&state=${state}`
  void fetch(`${redirect}/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: q })
}

function make(): M365Account {
  return createM365Account({
    client: entra,
    readConfig: () => config,
    sessionAccount: () => session,
    policyAllows: () => policyOk,
    openExternal: fakeBrowser
  })
}

function setup(): void {
  entra = new FakeEntra()
  session = FAKE_SESSION
  policyOk = true
  config = cfg
  opened = []
  browserCode = 'fake-code'
  browserExtra = ''
  account = make()
}

afterEach(() => undefined)

describe('m365 account', () => {
  it('not_configured without Azure config, no network', async () => {
    setup()
    config = null
    expect((await account.status()).status).toBe('not_configured')
    expect((await account.connect({ mail: true })).status).toBe('not_configured')
    expect(entra.calls).toEqual([])
  })

  it('blocked_by_policy when policy denies', async () => {
    setup()
    policyOk = false
    expect((await account.status()).status).toBe('blocked_by_policy')
    expect((await account.connect({ mail: true })).status).toBe('blocked_by_policy')
    expect(entra.calls).toEqual([])
  })

  it('not_connected when no cached account', async () => {
    setup()
    expect((await account.status()).status).toBe('not_connected')
  })

  it('completes a full connect through a fake browser fetching the redirect URL', async () => {
    setup()
    entra.grant = ['openid', 'https://graph.microsoft.com/Mail.Read', 'User.Read', 'Sites.Read.All']
    const r = await account.connect({ mail: true })
    expect(r.status).toBe('connected')
    expect(opened).toHaveLength(1)
    // names only; unknown/forbidden scopes are dropped, prefix stripped
    expect(r.grantedScopes).toEqual(['openid', 'Mail.Read', 'User.Read'])
    expect(JSON.stringify(r)).not.toMatch(/token|fake-code/i)
    expect((await account.status()).status).toBe('connected')
  })

  it('refuses a sharePoint / Files.Read.All request before any network call', async () => {
    setup()
    const r = await account.connect({ sharePoint: true } as never)
    expect(r.status).toBe('blocked_by_policy')
    expect(r.error).toBe('scope_refused')
    expect(opened).toEqual([])
    expect(entra.calls).toEqual([])
  })

  it.each([
    ['AADSTS65001 consent required', 'needs_admin_consent'],
    ['AADSTS53003 blocked', 'blocked_by_policy'],
    ['AADSTS700016 unknown app', 'not_configured'],
    ['AADSTS700082 refresh expired', 'expired'],
    ['AADSTS65004 declined', 'not_connected'],
    ['AADSTS50076 mfa', 'not_connected'],
    ['socket hang up', 'not_connected']
  ])('maps redeem failure %s to %s', async (msg, expected) => {
    setup()
    entra.failNext = new Error(msg)
    const r = await account.connect({ mail: true })
    expect(r.status).toBe(expected)
    expect(JSON.stringify(r)).not.toContain(msg)
  })

  it('offers adminConsentUrl on needs_admin_consent', async () => {
    setup()
    entra.failNext = new Error('AADSTS65001')
    const r = await account.connect({ mail: true, calendar: true })
    expect(r.status).toBe('needs_admin_consent')
    expect(r.adminConsentUrl).toContain(`/${FAKE_TENANT}/v2.0/adminconsent?`)
    expect(r.adminConsentUrl).toContain('Mail.Read')
    expect(r.adminConsentUrl).not.toMatch(/\.All|ReadWrite|default/)
  })

  it('maps an error redirect (admin consent) from the browser too', async () => {
    setup()
    browserExtra = ''
    const orig = fakeBrowser
    expect(orig).toBeDefined()
    account = createM365Account({
      client: entra,
      readConfig: () => config,
      sessionAccount: () => session,
      policyAllows: () => true,
      openExternal: async (url) => {
        const u = new URL(url)
        const q = new URLSearchParams({
          error: 'access_denied',
          error_description: 'AADSTS65001 needs consent',
          state: u.searchParams.get('state') as string
        })
        void fetch(`${u.searchParams.get('redirect_uri')}/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: q.toString() })
      }
    })
    const r = await account.connect({ mail: true })
    expect(r.status).toBe('needs_admin_consent')
  })

  it('purges and reports blocked_by_policy on a foreign tenant claim', async () => {
    setup()
    entra.tenantId = FAKE_OTHER_TENANT
    const r = await account.connect({ mail: true })
    expect(r.status).toBe('blocked_by_policy')
    expect(entra.purged).toBe(1)
    expect(r.grantedScopes).toEqual([])
  })

  it('status() purges a cached account from a foreign tenant', async () => {
    setup()
    entra.silentResult = {
      tenantId: FAKE_OTHER_TENANT,
      grantedScopes: ['User.Read'],
      username: FAKE_SESSION_EMAIL
    }
    expect((await account.status()).status).toBe('blocked_by_policy')
    expect(entra.purged).toBe(1)
  })

  describe('account isolation [REVIEW-S1011-F10-1]', () => {
    it('hints the sign-in with the session e-mail', async () => {
      setup()
      await account.connect({ mail: true })
      expect(entra.lastLoginHint).toBe(FAKE_SESSION_EMAIL)
    })

    it('refuses an account that is not the session account (bob redeems while alice is signed in) and removes it', async () => {
      setup()
      entra.username = 'bob@contoso.test'
      const r = await account.connect({ mail: true })
      expect(r).toMatchObject({ status: 'blocked_by_policy', grantedScopes: [], error: 'account_mismatch' })
      expect(entra.removed).toEqual(['bob@contoso.test'])
      expect((await account.status()).status).toBe('not_connected')
      expect(JSON.stringify(r)).not.toContain('bob')
    })

    it('refuses a session account outside the allowed domain and removes it', async () => {
      setup()
      session = { email: FAKE_SESSION_EMAIL, allowedDomain: 'other.test' }
      const r = await account.connect({ mail: true })
      expect(r).toMatchObject({ status: 'blocked_by_policy', error: 'account_mismatch' })
      expect(entra.removed).toEqual([FAKE_SESSION_EMAIL])
    })

    it('matches the session e-mail case-insensitively', async () => {
      setup()
      entra.username = FAKE_SESSION_EMAIL.toUpperCase()
      expect((await account.connect({ mail: true })).status).toBe('connected')
      expect(entra.removed).toEqual([])
    })

    it('status() refuses and removes a cached account that is not the session account', async () => {
      setup()
      entra.silentResult = { tenantId: FAKE_TENANT, grantedScopes: ['Mail.Read'], username: 'bob@contoso.test' }
      const view = await account.status()
      expect(view).toMatchObject({ status: 'blocked_by_policy', grantedScopes: [], error: 'account_mismatch' })
      expect(entra.removed).toEqual(['bob@contoso.test'])
    })

    it('with no signed-in session nothing connects and Entra is never contacted', async () => {
      setup()
      session = null
      expect(await account.connect({ mail: true })).toMatchObject({ status: 'blocked_by_policy' })
      expect((await account.status()).status).toBe('not_connected')
      expect(entra.calls).toEqual([])
      expect(opened).toEqual([])
    })
  })

  it('status() maps silent failures: expired, and transient keeps not_connected', async () => {
    setup()
    entra.failNext = new Error('invalid_grant AADSTS700082')
    expect((await account.status()).status).toBe('expired')
    entra.failNext = new Error('ECONNRESET')
    expect((await account.status()).status).toBe('not_connected')
  })

  it('is single-flight', async () => {
    setup()
    const first = account.connect({ mail: true })
    const second = await account.connect({ mail: true })
    expect(second.error).toBe('busy')
    expect((await first).status).toBe('connected')
  })

  it('does not hold a loopback open after a failed begin', async () => {
    setup()
    entra.authCodeUrl = async () => {
      throw new Error('AADSTS700016')
    }
    expect((await account.connect({ mail: true })).status).toBe('not_configured')
    entra.authCodeUrl = FakeEntra.prototype.authCodeUrl.bind(entra)
    expect((await account.connect({ mail: true })).status).toBe('connected')
  })
})
