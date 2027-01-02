import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('electron')
// Same isolation as auth.test.ts: never inherit this machine's real ProgramData admin policy.
vi.mock('./win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./win-security')>()
  return {
    ...actual,
    readTrustedAdminManaged: vi.fn((): string | null => null)
  }
})
// ASKTOTO_ALLOW_NO_SSO=1 counts only for a scripted harness launch, which runs with the Node inspector live
// (auth-enforcement.ts). The shipped binary has the inspector fused off, so the default here is an installed seat.
vi.mock('node:inspector', () => ({ url: vi.fn((): string | undefined => undefined) }))

// F-01 — with no SSO configuration at all, a PACKAGED build must fail closed instead of letting every
// privileged IPC through. Dev builds, the machine-wide managed-config `allowNoSso: true` opt-out, and
// ASKTOTO_ALLOW_NO_SSO=1 on a scripted harness launch (inspector live) keep the old single-user pass-through.
// Each test gets its own module instance (vi.resetModules() + dynamic import)
// because auth.ts keeps `loaded`/`session` at module level.
describe('packaged build without SSO configuration fails closed (F-01)', () => {
  const ENV = [
    'AZURE_CLIENT_ID',
    'AZURE_TENANT_ID',
    'ASKTOTO_ALLOWED_DOMAIN',
    'ASKTOTO_REQUIRE_AUTH',
    'ASKTOTO_ALLOW_NO_SSO'
  ]
  let ud: string
  let saved: Record<string, string | undefined>
  const HARNESS_INSPECTOR = 'ws://127.0.0.1:9229/harness'

  async function loadAuth(
    isPackaged: boolean,
    adminManaged: string | null = null,
    liveInspector?: string
  ): Promise<typeof import('./auth')> {
    const electron = await import('electron')
    const winSecurity = await import('./win-security')
    const inspector = await import('node:inspector')
    ;(inspector.url as ReturnType<typeof vi.fn>).mockReturnValue(liveInspector)
    ;(winSecurity.readTrustedAdminManaged as ReturnType<typeof vi.fn>).mockReturnValue(adminManaged)
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((n: string) =>
      n === 'userData' ? ud : join(ud, n)
    )
    ;(electron.app as { isPackaged?: boolean }).isPackaged = isPackaged
    return import('./auth')
  }

  beforeEach(() => {
    vi.resetModules()
    ud = mkdtempSync(join(tmpdir(), 'asktoto-auth-no-sso-'))
    saved = {}
    for (const k of ENV) {
      saved[k] = process.env[k]
      delete process.env[k]
    }
  })

  afterEach(() => {
    rmSync(ud, { recursive: true, force: true })
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    vi.restoreAllMocks()
  })

  const COMPANY = { clientId: 'c', tenantId: '11111111-1111-1111-1111-111111111111', allowedDomain: 'example.invalid' }
  const other = '22222222-2222-2222-2222-222222222222'

  it('variables never choose where an installed app signs in, with a company policy or without', async () => {
    process.env.AZURE_CLIENT_ID = 'other'
    process.env.AZURE_TENANT_ID = other
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'other.invalid'
    expect((await loadAuth(true, JSON.stringify({ azure: COMPANY }))).readConfig()).toEqual(COMPANY)
    vi.resetModules()
    expect((await loadAuth(true)).authStatus()).toMatchObject({ configured: false, enforced: true })
    vi.resetModules()
    expect((await loadAuth(false, JSON.stringify({ azure: COMPANY }))).readConfig()?.tenantId).toBe(other)
  })

  it('blocks privileged IPC and raises the SignInWall', async () => {
    const auth = await loadAuth(true)
    const status = auth.authStatus()
    expect(status.configured).toBe(false)
    expect(status.signedIn).toBe(false)
    expect(status.enforced).toBe(true)
    expect(auth.requireAuth()).toBe(false)
  })

  it('signIn() refuses instead of reporting "nothing to sign in to"', async () => {
    const auth = await loadAuth(true)
    const result = await auth.signIn()
    expect(result.ok).toBe(false)
    expect(result.configured).toBe(false)
    expect(result.error).toMatch(/not configured/i)
    expect(auth.requireAuth()).toBe(false)
  })

  it('does not let the walled renderer write its own SSO IDs (a local user could pick their own tenant)', async () => {
    const auth = await loadAuth(true)
    expect(auth.ssoBootstrapAllowed()).toBe(false)
  })

  it('keeps the pass-through when machine-wide managed-config sets allowNoSso (Finder/Start-menu launches)', async () => {
    const auth = await loadAuth(true, JSON.stringify({ allowNoSso: true }))
    expect(auth.authStatus().enforced).toBe(false)
    expect(auth.requireAuth()).toBe(true)
    expect(await auth.signIn()).toEqual({ ok: true, configured: false })
  })

  it('ignores allowNoSso in the per-user managed-config, which the walled user can write', async () => {
    writeFileSync(join(ud, 'managed-config.json'), JSON.stringify({ allowNoSso: true }))
    const auth = await loadAuth(true)
    expect(auth.authStatus().enforced).toBe(true)
    expect(auth.requireAuth()).toBe(false)
  })

  it('only honours allowNoSso === true and survives malformed admin content', async () => {
    expect((await loadAuth(true, JSON.stringify({ allowNoSso: 'true' }))).requireAuth()).toBe(false)
    vi.resetModules()
    expect((await loadAuth(true, '{not json')).requireAuth()).toBe(false)
  })

  it('an admin requireAuth lock still wins over admin allowNoSso', async () => {
    const auth = await loadAuth(true, JSON.stringify({ allowNoSso: true, requireAuth: true }))
    expect(auth.requireAuth()).toBe(false)
  })

  it('ignores ASKTOTO_ALLOW_NO_SSO=1 on an installed seat, where the inspector is fused off', async () => {
    process.env.ASKTOTO_ALLOW_NO_SSO = '1'
    const auth = await loadAuth(true)
    expect(auth.authStatus().enforced).toBe(true)
    expect(auth.requireAuth()).toBe(false)
    const result = await auth.signIn()
    expect(result.ok).toBe(false)
    expect(result.configured).toBe(false)
  })

  it('a live inspector alone is no opt-out', async () => {
    const auth = await loadAuth(true, null, HARNESS_INSPECTOR)
    expect(auth.authStatus().enforced).toBe(true)
    expect(auth.requireAuth()).toBe(false)
  })

  it('keeps the pass-through for a scripted harness launch: ASKTOTO_ALLOW_NO_SSO=1 with the inspector live', async () => {
    process.env.ASKTOTO_ALLOW_NO_SSO = '1'
    const auth = await loadAuth(true, null, HARNESS_INSPECTOR)
    expect(auth.authStatus().enforced).toBe(false)
    expect(auth.requireAuth()).toBe(true)
    expect(await auth.signIn()).toEqual({ ok: true, configured: false })
    expect(auth.ssoBootstrapAllowed()).toBe(false)
  })

  it('keeps the dev pass-through in an unpackaged build', async () => {
    const auth = await loadAuth(false)
    expect(auth.authStatus().enforced).toBe(false)
    expect(auth.requireAuth()).toBe(true)
  })

  it('an org requireAuth lock still wins over the opt-out', async () => {
    process.env.ASKTOTO_ALLOW_NO_SSO = '1'
    process.env.ASKTOTO_REQUIRE_AUTH = '1'
    const auth = await loadAuth(true, null, HARNESS_INSPECTOR)
    expect(auth.requireAuth()).toBe(false)
  })

  // The local single-user owner session keys off exactly this status triple (owner-session-authority passThroughActive).
  const passThrough = (a: typeof import('./auth')): boolean => {
    const st = a.authStatus()
    return !st.signedIn && !st.configured && st.enforced === false
  }

  it('reports the pass-through to the owner session only when it is legitimately active', async () => {
    expect(passThrough(await loadAuth(false))).toBe(true)
    vi.resetModules()
    process.env.ASKTOTO_ALLOW_NO_SSO = '1'
    expect(passThrough(await loadAuth(true, null, HARNESS_INSPECTOR))).toBe(true)
    vi.resetModules()
    delete process.env.ASKTOTO_ALLOW_NO_SSO
    expect(passThrough(await loadAuth(true, JSON.stringify({ allowNoSso: true })))).toBe(true)
  })

  it('never reports the pass-through for a packaged build without config or allowNoSso, or with SSO configured', async () => {
    expect(passThrough(await loadAuth(true))).toBe(false)
    vi.resetModules()
    process.env.ASKTOTO_ALLOW_NO_SSO = '1'
    expect(passThrough(await loadAuth(true))).toBe(false)
    vi.resetModules()
    process.env.ASKTOTO_ALLOW_NO_SSO = '1'
    const auth = await loadAuth(true, JSON.stringify({ azure: COMPANY }))
    expect(auth.authStatus().configured).toBe(true)
    expect(passThrough(auth)).toBe(false)
    expect(auth.requireAuth()).toBe(false)
  })
})
