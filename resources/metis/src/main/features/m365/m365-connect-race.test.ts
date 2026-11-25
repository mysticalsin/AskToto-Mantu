import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_CLIENT, FAKE_SESSION, FAKE_TENANT, FakeEntra } from './__fixtures__/fake-entra'
import { createM365Account, type M365Account } from './m365-account'
import { createM365StateStore, M365_STATE_FILE } from './m365-state-store'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function build(openExternal: (account: () => M365Account, url: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'synthetic-m365-race-'))
  dirs.push(dir)
  const file = join(dir, M365_STATE_FILE)
  const entra = new FakeEntra()
  let session: typeof FAKE_SESSION | null = FAKE_SESSION
  const account: M365Account = createM365Account({
    client: entra,
    readConfig: () => ({ tenantId: FAKE_TENANT, clientId: FAKE_CLIENT }),
    sessionAccount: () => session,
    policyAllows: () => true,
    openExternal: (url) => openExternal(() => account, url),
    state: createM365StateStore(file)
  })
  return { entra, account, file, signOutSession: () => (session = null) }
}

/** What the browser does: form_posts the answer to the redirect. */
const answer = (url: string): Promise<Response> => {
  const [base, query] = redirectFor(url).split('/?')
  return fetch(`${base}/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: query })
}
const redirectFor = (url: string): string => {
  const u = new URL(url)
  return `${u.searchParams.get('redirect_uri')}/?code=fake-code&state=${u.searchParams.get('state')}`
}

describe('sign-out while a Connect is in flight [REVIEW-S1213-S12-1]', () => {
  it('sign-out while the browser step is pending cancels the Connect: nothing redeemed, no state file', async () => {
    const t = build(async (account) => {
      await account().onSignedOut()
    })
    const r = await t.account.connect({ mail: true })
    expect(r).toMatchObject({ status: 'not_connected', error: 'cancelled' })
    expect(t.entra.calls).not.toContain('redeemCode')
    expect(existsSync(t.file)).toBe(false)
  })

  it('sign-out during the code redeem removes the freshly cached account and writes no state', async () => {
    const t = build(async (_a, url) => {
      void answer(url)
    })
    t.entra.beforeRedeem = async () => {
      await t.account.onSignedOut()
      t.signOutSession()
    }
    const r = await t.account.connect({ mail: true })
    expect(r).toMatchObject({ status: 'not_connected', grantedScopes: [] })
    expect(r.status).not.toBe('connected')
    expect(t.entra.removed).toEqual([FAKE_SESSION.email])
    expect(existsSync(t.file)).toBe(false)
  })

  it('disconnect during the code redeem also invalidates the Connect', async () => {
    const t = build(async (_a, url) => {
      void answer(url)
    })
    t.entra.beforeRedeem = async () => {
      await t.account.disconnect()
    }
    const r = await t.account.connect({ mail: true })
    expect(r.status).toBe('not_connected')
    expect(existsSync(t.file)).toBe(false)
  })

  it('a Connect that starts after sign-in still completes normally', async () => {
    const t = build(async (_a, url) => {
      void answer(url)
    })
    expect((await t.account.connect({ mail: true })).status).toBe('connected')
    expect(existsSync(t.file)).toBe(true)
  })
})

describe('status() racing a disconnect [REVIEW-S1213-S12-5]', () => {
  it('a status probe in flight when Disconnect runs reports not_connected and does not re-write the state file', async () => {
    const t = build(async () => undefined)
    await createM365StateStore(t.file).write(['User.Read'])
    t.entra.silentResult = { tenantId: FAKE_TENANT, grantedScopes: ['User.Read'], username: FAKE_SESSION.email }
    t.entra.beforeSilent = async () => {
      t.entra.beforeSilent = null
      await t.account.disconnect()
    }
    const r = await t.account.status()
    expect(r).toEqual({ status: 'not_connected', grantedScopes: [] })
    expect(existsSync(t.file)).toBe(false)
  })

  it('after Disconnect a later status() stays not_connected although the session account is still cached', async () => {
    const t = build(async () => undefined)
    await createM365StateStore(t.file).write(['User.Read'])
    t.entra.silentResult = { tenantId: FAKE_TENANT, grantedScopes: ['User.Read'], username: FAKE_SESSION.email }
    await t.account.disconnect()
    expect((await t.account.status()).status).toBe('not_connected')
    expect(t.entra.silentResult?.username).toBe(FAKE_SESSION.email)
    expect(existsSync(t.file)).toBe(false)
  })
})

describe('empty-username account [REVIEW-S1213-F10-a]', () => {
  it('is refused and removed from the cache, not just refused', async () => {
    const t = build(async (_a, url) => {
      void answer(url)
    })
    t.entra.username = ''
    const r = await t.account.connect({ mail: true })
    expect(r).toMatchObject({ status: 'blocked_by_policy', error: 'account_mismatch' })
    expect(t.entra.removed).toEqual([''])
    expect(existsSync(t.file)).toBe(false)
  })
})

describe('status() while a Connect waits for the browser step', () => {
  it('reports the running consent, then the final state once the browser step ends', async () => {
    let during: Awaited<ReturnType<M365Account['status']>> | null = null
    const t = build(async (account, url) => {
      during = await account().status()
      void answer(url)
    })
    const r = await t.account.connect({ mail: true })
    expect(during).toEqual({ status: 'not_connected', grantedScopes: [], connecting: true })
    expect(r.status).toBe('connected')
    expect(await t.account.status()).toMatchObject({
      status: 'connected',
      grantedScopes: expect.arrayContaining(['Mail.Read'])
    })
    expect((await t.account.status()).connecting).toBeUndefined()
  })
})
