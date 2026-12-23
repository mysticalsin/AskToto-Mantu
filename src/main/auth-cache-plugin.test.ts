import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { TokenCacheContext } from '@azure/msal-node'

vi.mock('electron')
const held = vi.hoisted(() => ({ times: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      if (held.times-- > 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      actual.renameSync(from, to)
    }
  }
})
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }
}))
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  readTrustedAdminManaged: vi.fn(() => null)
}))

const TENANT = '00000000-0000-4000-8000-000000000001'
const A = 'owner-a@example.test'
const B = 'owner-b@example.test'

const EMPTY_SERIALIZED = JSON.stringify({
  Account: {},
  IdToken: {},
  AccessToken: {},
  RefreshToken: {},
  AppMetadata: {}
})
const cacheWith = (username: string, secret: string): string =>
  JSON.stringify({
    Account: { [`${username}-login.example.test-${TENANT}`]: { username } },
    IdToken: {},
    AccessToken: {},
    RefreshToken: { [`${username}-rt`]: { secret } },
    AppMetadata: {}
  })
const accountsIn = (json: string): string[] =>
  Object.values((JSON.parse(json).Account ?? {}) as Record<string, { username: string }>).map((a) => a.username)

/** The library's context: deserialize replaces the store and marks it changed; serialize returns the store. */
function fakeContext(store: string | null) {
  const ctx = {
    store,
    changed: false,
    get cacheHasChanged() {
      return ctx.changed
    },
    tokenCache: {
      deserialize: vi.fn((json: string) => {
        ctx.store = json
        ctx.changed = true
      }),
      serialize: vi.fn(() => ctx.store ?? EMPTY_SERIALIZED)
    }
  }
  return ctx
}

/** What the library does when a refreshed token arrives: store it only if the account is still in the store. */
function refreshLands(ctx: ReturnType<typeof fakeContext>, username: string, secret: string): void {
  if (!ctx.store || !accountsIn(ctx.store).includes(username)) return
  ctx.store = cacheWith(username, secret)
  ctx.changed = true
}

const asContext = (ctx: ReturnType<typeof fakeContext>): TokenCacheContext => ctx as unknown as TokenCacheContext

describe('the sign-in token cache plugin keeps the file as the authority', () => {
  let root: string
  let profile: string
  let cachePath: string
  let auth: typeof import('./auth')
  let electron: typeof import('electron')
  let secrets: typeof import('./secrets')

  async function writeSession(email: string): Promise<void> {
    mkdirSync(profile, { recursive: true })
    writeFileSync(
      join(profile, 'auth-session.bin'),
      secrets.encryptSecret(
        JSON.stringify({ email, name: 'Synthetic owner', domain: 'example.test', tid: TENANT, at: Date.now() })
      )
    )
  }

  function writeCache(json: string): void {
    mkdirSync(profile, { recursive: true })
    writeFileSync(cachePath, secrets.encryptSecret(json))
  }

  beforeEach(async () => {
    vi.resetModules()
    root = mkdtempSync(join(tmpdir(), 'asktoto-auth-cache-plugin-'))
    profile = join(root, 'profile-a')
    cachePath = join(profile, 'msal-cache.bin')
    electron = await import('electron')
    vi.mocked(electron.app.getPath).mockImplementation((name) => (name === 'userData' ? profile : join(profile, name)))
    vi.stubEnv('AZURE_CLIENT_ID', 'synthetic-client')
    vi.stubEnv('AZURE_TENANT_ID', TENANT)
    vi.stubEnv('ASKTOTO_ALLOWED_DOMAIN', 'example.test')
    secrets = await import('./secrets')
    auth = await import('./auth')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  it('a token refresh that lands after sign-out does not recreate the cache file', async () => {
    writeCache(cacheWith(A, 'synthetic-rt-1'))
    await writeSession(A)
    const plugin = auth.makeCachePlugin()

    const load = fakeContext(null)
    await plugin.beforeCacheAccess(asContext(load))
    expect(load.tokenCache.deserialize).toHaveBeenCalledWith(cacheWith(A, 'synthetic-rt-1'))

    auth.signOut()
    expect(existsSync(cachePath)).toBe(false)
    expect(existsSync(join(profile, 'auth-session.bin'))).toBe(false)

    const response = fakeContext(load.store)
    await plugin.beforeCacheAccess(asContext(response))
    refreshLands(response, A, 'synthetic-rt-2')
    await plugin.afterCacheAccess(asContext(response))

    expect(existsSync(cachePath)).toBe(false)
  })

  it('a signed-out cache round never creates an empty cache file', async () => {
    const plugin = auth.makeCachePlugin()
    const ctx = fakeContext(null)
    await plugin.beforeCacheAccess(asContext(ctx))
    await plugin.afterCacheAccess(asContext(ctx))
    expect(existsSync(cachePath)).toBe(false)
  })

  it('the first sign-in still writes the cache file when none exists', async () => {
    const plugin = auth.makeCachePlugin()
    const ctx = fakeContext(null)
    await plugin.beforeCacheAccess(asContext(ctx))
    ctx.store = cacheWith(B, 'synthetic-rt-b')
    ctx.changed = true
    await plugin.afterCacheAccess(asContext(ctx))
    expect(existsSync(cachePath)).toBe(true)
    expect(secrets.decryptSecret(readFileSync(cachePath))).toBe(cacheWith(B, 'synthetic-rt-b'))
  })

  it('saves the cache although Windows briefly holds the file', async () => {
    const platform = process.platform
    const plugin = auth.makeCachePlugin()
    const ctx = fakeContext(null)
    await plugin.beforeCacheAccess(asContext(ctx))
    ctx.store = cacheWith(B, 'synthetic-rt-b')
    ctx.changed = true
    secrets.encryptSecret('creates the key file before the hold')
    held.times = 2
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      await plugin.afterCacheAccess(asContext(ctx))
    } finally {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      held.times = 0
    }
    expect(secrets.decryptSecret(readFileSync(cachePath))).toBe(cacheWith(B, 'synthetic-rt-b'))
  })

  it('an emptied store still replaces an existing cache file', async () => {
    writeCache(cacheWith(A, 'synthetic-rt-1'))
    const plugin = auth.makeCachePlugin()
    const ctx = fakeContext(null)
    await plugin.beforeCacheAccess(asContext(ctx))
    ctx.store = EMPTY_SERIALIZED
    ctx.changed = true
    await plugin.afterCacheAccess(asContext(ctx))
    expect(secrets.decryptSecret(readFileSync(cachePath))).toBe(EMPTY_SERIALIZED)
  })
})
