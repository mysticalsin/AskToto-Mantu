import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_CLIENT, FAKE_SESSION, FAKE_SESSION_EMAIL, FAKE_TENANT, FakeEntra } from './__fixtures__/fake-entra'
import { createM365Account, type M365Account } from './m365-account'
import { createM365StateStore, M365_STATE_FILE, type M365StateStore } from './m365-state-store'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'synthetic-m365-state-'))
  dirs.push(d)
  return d
}

describe('m365 state store', () => {
  it('holds only connected, grantedScopes and updatedAt, never a token', async () => {
    const dir = tmp()
    const store = createM365StateStore(join(dir, M365_STATE_FILE), () => 1234)
    await store.write(['Mail.Read', 'Sites.Read.All', 'User.Read', 'Mail.Read'])
    const raw = JSON.parse(readFileSync(join(dir, M365_STATE_FILE), 'utf8')) as Record<string, unknown>
    expect(Object.keys(raw).sort()).toEqual(['connected', 'grantedScopes', 'updatedAt'])
    expect(raw).toEqual({ connected: true, grantedScopes: ['Mail.Read', 'User.Read'], updatedAt: 1234 })
    expect(await store.read()).toEqual({ connected: true, grantedScopes: ['Mail.Read', 'User.Read'], updatedAt: 1234 })
    expect(readdirSync(dir)).toEqual([M365_STATE_FILE])
  })

  it('reads a missing, corrupt or extra-keyed file as not connected', async () => {
    const dir = tmp()
    const file = join(dir, M365_STATE_FILE)
    const store = createM365StateStore(file)
    expect(await store.read()).toEqual({ connected: false, grantedScopes: [], updatedAt: 0 })
    writeFileSync(file, '{nope')
    expect((await store.read()).connected).toBe(false)
    writeFileSync(file, JSON.stringify({ connected: true, grantedScopes: [], updatedAt: 1, accessToken: 'x' }))
    expect((await store.read()).connected).toBe(false)
  })

  it('clear removes the file and is idempotent', async () => {
    const dir = tmp()
    const file = join(dir, M365_STATE_FILE)
    const store = createM365StateStore(file)
    await store.write(['Mail.Read'])
    await store.clear()
    await store.clear()
    expect(existsSync(file)).toBe(false)
  })
})

describe('m365 account disconnect and sign-out', () => {
  let entra: FakeEntra
  let store: M365StateStore
  let file: string
  let audits: Array<[string, Record<string, unknown>]>
  let account: M365Account

  async function setup(): Promise<void> {
    entra = new FakeEntra()
    entra.silentResult = {
      tenantId: FAKE_TENANT,
      grantedScopes: ['Mail.Read', 'User.Read'],
      username: FAKE_SESSION_EMAIL
    }
    file = join(tmp(), M365_STATE_FILE)
    store = createM365StateStore(file)
    await store.write(['Mail.Read', 'User.Read'])
    audits = []
    account = createM365Account({
      client: entra,
      readConfig: () => ({ tenantId: FAKE_TENANT, clientId: FAKE_CLIENT }),
      sessionAccount: () => FAKE_SESSION,
      policyAllows: () => true,
      openExternal: async () => undefined,
      state: store,
      audit: (event, detail) => audits.push([event, detail])
    })
  }

  it('disconnect removes the MSAL account and the state file and audits outcome=disconnected', async () => {
    await setup()
    const view = await account.disconnect()
    expect(view).toEqual({ status: 'not_connected', grantedScopes: [] })
    expect(entra.calls).toContain('removeResearchAccounts')
    // [REVIEW-S1213-S12-3] the shared sign-in (session) account survives; the research marker is what is gone.
    expect(entra.silentResult?.username).toBe(FAKE_SESSION_EMAIL)
    expect(existsSync(file)).toBe(false)
    expect(audits).toEqual([['m365.consent', { outcome: 'disconnected' }]])
    expect((await account.status()).status).toBe('not_connected')
  })

  it('disconnect still erases local state when the cache removal fails, and reports it', async () => {
    await setup()
    entra.failRemove = true
    const view = await account.disconnect()
    // [REVIEW-S1213-S12-2] the refresh token may still be cached: never report "not connected".
    expect(view).toEqual({ status: 'connected', grantedScopes: [], error: 'disconnect_failed' })
    // The cache could not be cleaned: the marker stays and status keeps saying connected.
    expect(existsSync(file)).toBe(true)
    expect(audits[0]?.[1]).toEqual({ outcome: 'disconnect_cache_failed' })
    expect((await account.status()).status).toBe('connected')
  })

  it('owner sign-out leaves the state not_connected', async () => {
    await setup()
    await account.onSignedOut()
    expect(existsSync(file)).toBe(false)
    expect((await store.read()).connected).toBe(false)
    entra.silentResult = null // sign-out removes msal-cache.bin through the credential inventory
    expect((await account.status()).status).toBe('not_connected')
    expect(audits.map((a) => a[0])).toEqual([])
  })

  it('a successful status check records only names in the state file', async () => {
    await setup()
    await store.write(['User.Read'])
    const view = await account.status()
    expect(view.status).toBe('connected')
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(Object.keys(raw).sort()).toEqual(['connected', 'grantedScopes', 'updatedAt'])
    expect(JSON.stringify(raw)).not.toMatch(/token/i)
  })
})
