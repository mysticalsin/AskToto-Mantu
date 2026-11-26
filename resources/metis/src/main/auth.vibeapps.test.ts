import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { authStatus, getGraphTokenOutcome, readConfig, requireAuth, signIn, signOut } from './auth'
import { getEnrollmentIdToken } from './auth-enrollment-token'
import { VIBEAPPS_CLIENT_ID } from './auth-identity-config'
import { openVibeAppsWindow } from './auth-vibeapps-window'
import { readTrustedAdminManaged } from './win-security'

vi.mock('electron')
vi.mock('./auth-vibeapps-window', () => ({ openVibeAppsWindow: vi.fn() }))
// Never inherit this machine's admin policy (same stub as auth.test.ts).
vi.mock('./win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./win-security')>()
  return {
    ...actual,
    adminManagedConfigPath: vi.fn(() => join(app.getPath('userData'), 'admin-managed-config.json')),
    readTrustedAdminManaged: vi.fn((): string | null => null)
  }
})

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const ENV = [
  'METIS_IDENTITY_URL',
  'AZURE_CLIENT_ID',
  'AZURE_TENANT_ID',
  'ASKTOTO_ALLOWED_DOMAIN',
  'ASKTOTO_REQUIRE_AUTH'
]

/** Stand in for the sign-in window: land back on VibeApps, where /api/me answers `me`. */
function vibeAppsAnswers(me: unknown): void {
  vi.mocked(openVibeAppsWindow).mockImplementation((_url, hooks) => {
    setTimeout(() => hooks.onNavigated('https://vibeapps.example.test/run/metis/'), 0)
    return { fetchJson: async () => ({ status: 200, body: me }), close: () => {} }
  })
}

const signedIn = (email = 'sam.lee@mantu.test') => ({
  user: { id: 'user-1', email, name: 'Sam Lee', roles: [], isAuthenticated: true }
})

describe('VibeApps sign-in through auth.ts', () => {
  let ud: string

  beforeEach(() => {
    ud = mkdtempSync(join(tmpdir(), 'asktoto-auth-vibeapps-'))
    vi.mocked(app.getPath).mockImplementation((n: string) => (n === 'userData' ? ud : join(ud, n)))
    for (const k of ENV) delete process.env[k]
    process.env.METIS_IDENTITY_URL = 'https://vibeapps.example.test/run/metis/'
    process.env.AZURE_TENANT_ID = TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'mantu.test'
  })

  afterEach(() => {
    vi.mocked(readTrustedAdminManaged).mockReturnValue(null)
    signOut()
    for (const k of ENV) delete process.env[k]
    rmSync(ud, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('resolves the VibeApps policy ahead of an Entra config, and says which provider runs', () => {
    process.env.AZURE_CLIENT_ID = 'entra-client'
    expect(readConfig()).toEqual({ clientId: VIBEAPPS_CLIENT_ID, tenantId: TENANT, allowedDomain: 'mantu.test' })
    expect(authStatus()).toMatchObject({
      configured: true,
      signedIn: false,
      domain: 'mantu.test',
      provider: 'vibeapps'
    })
    delete process.env.METIS_IDENTITY_URL
    expect(authStatus().provider).toBe('entra')
  })

  it('reads an identity block from admin-trusted policy, never from the user-writable managed-config file', () => {
    const identity = { url: 'https://vibeapps.example.test/run/metis/', tenantId: TENANT, allowedDomain: 'mantu.test' }
    delete process.env.METIS_IDENTITY_URL
    process.env.AZURE_CLIENT_ID = 'entra-client'

    // A user-writable file must not choose which server Métis believes about the user.
    writeFileSync(join(ud, 'managed-config.json'), JSON.stringify({ identity }))
    expect(readConfig()?.clientId).toBe('entra-client')

    vi.mocked(readTrustedAdminManaged).mockReturnValue(JSON.stringify({ identity }))
    expect(readConfig()?.clientId).toBe(VIBEAPPS_CLIENT_ID)
  })

  it('signs in through the VibeApps window and opens the session every gate reads', async () => {
    vibeAppsAnswers(signedIn())
    expect(await signIn()).toEqual({ ok: true, configured: true, email: 'sam.lee@mantu.test' })
    expect(vi.mocked(openVibeAppsWindow).mock.calls[0][0]).toBe('https://vibeapps.example.test/run/metis/')
    expect(authStatus()).toMatchObject({ signedIn: true, email: 'sam.lee@mantu.test', name: 'Sam Lee' })
    expect(requireAuth()).toBe(true)
  })

  it('has no Microsoft Graph access and no SSO enrolment proof behind a VibeApps session', async () => {
    vibeAppsAnswers(signedIn())
    await signIn()
    expect(await getGraphTokenOutcome(['User.Read'])).toEqual({ ok: false, reason: 'not_configured' })
    expect(await getEnrollmentIdToken()).toBeNull()
  })

  it('refuses an account outside the allowed domain with the copy the sign-in wall expects', async () => {
    vibeAppsAnswers(signedIn('sam@elsewhere.test'))
    expect(await signIn()).toEqual({ ok: false, configured: true, error: 'Use your @mantu.test account.' })
    expect(authStatus().signedIn).toBe(false)
  })
})
