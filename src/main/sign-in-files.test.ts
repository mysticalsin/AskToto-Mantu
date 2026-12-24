import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, readFileSync: vi.fn(actual.readFileSync), existsSync: vi.fn(actual.existsSync) }
})
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  readTrustedAdminManaged: vi.fn((): string | null => null)
}))

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const ENV = [
  'AZURE_CLIENT_ID',
  'AZURE_TENANT_ID',
  'ASKTOTO_ALLOWED_DOMAIN',
  'ASKTOTO_REQUIRE_AUTH',
  'ASKTOTO_ALLOW_NO_SSO'
]

describe('the files behind the sign-in question', () => {
  let userData: string
  let clock: number

  beforeEach(async () => {
    vi.resetModules()
    for (const key of ENV) delete process.env[key]
    userData = mkdtempSync(join(tmpdir(), 'metis-sign-in-files-'))
    const { app } = await import('electron')
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    clock = 5_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const { readTrustedAdminManaged } = await import('./win-security')
    vi.mocked(readTrustedAdminManaged)
      .mockReset()
      .mockImplementation(() => null)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(userData, { recursive: true, force: true })
  })

  /** How often each file was looked at since the last call. */
  async function looks(): Promise<{ admin: number; user: number; sticky: number }> {
    const { existsSync, readFileSync } = await import('node:fs')
    const { readTrustedAdminManaged } = await import('./win-security')
    const of = (mock: unknown, file: string): number =>
      vi.mocked(mock as (path: string) => unknown).mock.calls.filter(([path]) => String(path).endsWith(file)).length
    const seen = {
      admin: vi.mocked(readTrustedAdminManaged).mock.calls.length,
      user: of(readFileSync, 'managed-config.json'),
      sticky: of(existsSync, 'auth-configured.flag')
    }
    for (const mock of [existsSync, readFileSync, readTrustedAdminManaged]) vi.mocked(mock as () => unknown).mockClear()
    return seen
  }

  async function signedInApp() {
    const { encryptSecret } = await import('./secrets')
    const session = { email: 'person@example.com', domain: 'example.com', tid: TENANT, at: Date.now() }
    writeFileSync(join(userData, 'auth-session.bin'), encryptSecret(JSON.stringify(session)))
    writeFileSync(join(userData, 'auth-configured.flag'), '1')
    writeFileSync(
      join(userData, 'auth-lkg-config.json'),
      JSON.stringify({ clientId: 'client-id', tenantId: TENANT, allowedDomain: 'example.com' })
    )
    return import('./auth')
  }

  it('looks at each file once for a second of questions in the running app', async () => {
    const { reuseSignInFiles } = await import('./sign-in-files')
    const auth = await signedInApp()
    expect(auth.requireAuth()).toBe(true)
    await looks()
    for (let asked = 0; asked < 100; asked += 1) expect(auth.requireAuth()).toBe(true)
    const before = await looks()
    expect(Math.min(before.admin, before.user, before.sticky)).toBeGreaterThanOrEqual(100)

    reuseSignInFiles()
    for (let asked = 0; asked < 100; asked += 1) {
      expect(auth.requireAuth()).toBe(true)
      clock += 9
    }
    expect(await looks()).toEqual({ admin: 1, user: 1, sticky: 1 })
  })

  it('a machine policy that arrives counts a second later at the latest, and so does its removal', async () => {
    const { reuseSignInFiles } = await import('./sign-in-files')
    const { requireAuth } = await import('./auth')
    const { readTrustedAdminManaged } = await import('./win-security')
    reuseSignInFiles()
    expect(requireAuth()).toBe(true)
    vi.mocked(readTrustedAdminManaged).mockImplementation(() => '{"requireAuth":true}')
    clock += 999
    expect(requireAuth()).toBe(true)
    clock += 1
    expect(requireAuth()).toBe(false)
    vi.mocked(readTrustedAdminManaged).mockImplementation(() => null)
    clock += 1_000
    expect(requireAuth()).toBe(true)
  })

  it('our own sign-out counts at once', async () => {
    const { reuseSignInFiles } = await import('./sign-in-files')
    const auth = await signedInApp()
    reuseSignInFiles()
    expect(auth.authStatus()).toMatchObject({ signedIn: true, configured: true, enforced: true })
    auth.signOut()
    expect(auth.authStatus()).toMatchObject({ signedIn: false, configured: false, enforced: false })
  })

  it('a recovered profile in the same folder counts at once', async () => {
    const { reuseSignInFiles } = await import('./sign-in-files')
    const auth = await signedInApp()
    reuseSignInFiles()
    expect(auth.authStatus()).toMatchObject({ signedIn: true, configured: true, enforced: true })
    auth.resetSpeechAuthProfile()
    expect(auth.authStatus()).toMatchObject({ enforced: true })
    // The recovery moves the old profile's files aside.
    for (const file of ['auth-session.bin', 'auth-configured.flag', 'auth-lkg-config.json'])
      renameSync(join(userData, file), join(userData, `recovered-${file}`))
    auth.completeSpeechAuthProfileReset()
    expect(auth.authStatus()).toMatchObject({ signedIn: false, configured: false, enforced: false })
  })

  it('another profile folder gets its own reading', async () => {
    const { reuseSignInFiles, userPolicyText } = await import('./sign-in-files')
    reuseSignInFiles()
    writeFileSync(join(userData, 'managed-config.json'), '{"requireAuth":true}')
    expect(userPolicyText()).toBe('{"requireAuth":true}')
    const other = mkdtempSync(join(tmpdir(), 'metis-sign-in-files-'))
    try {
      const { app } = await import('electron')
      vi.mocked(app.getPath).mockImplementation(() => other)
      expect(userPolicyText()).toBeNull()
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })
})
