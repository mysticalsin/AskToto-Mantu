import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, shell } from 'electron'
import { metisKeyId } from '@shared/metis-identity-token'
import { authStatus, getGraphTokenOutcome, readConfig, requireAuth, signIn, signOut } from './auth'
import { getEnrollmentIdToken } from './auth-enrollment-token'
import { VIBEAPPS_CLIENT_ID } from './auth-identity-config'
import { readTrustedAdminManaged } from './win-security'

vi.mock('electron')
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
const { privateKey } = generateKeyPairSync('ed25519')
const PUBLIC = createPublicKey(privateKey).export({ format: 'jwk' }).x as string
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
const ENV = [
  'METIS_IDENTITY_URL',
  'METIS_IDENTITY_PUBLIC_KEYS',
  'METIS_IDENTITY_ISSUER',
  'METIS_IDENTITY_ALLOW_UNVERIFIED',
  'AZURE_CLIENT_ID',
  'AZURE_TENANT_ID',
  'ASKTOTO_ALLOWED_DOMAIN',
  'ASKTOTO_REQUIRE_AUTH'
]

async function mint(challenge: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    iss: 'metis-identity/metis',
    aud: 'metis-desktop',
    sub: 'user-1',
    email: 'sam.lee@mantu.test',
    name: 'Sam Lee',
    tid: TENANT,
    trust: 'proxy',
    pkce: challenge,
    iat: now - 5,
    exp: now + 3600,
    jti: 'jti-1',
    ...overrides
  }
  const kid = await metisKeyId(Buffer.from(PUBLIC, 'base64url'))
  const input = `${b64({ alg: 'EdDSA', typ: 'JWT', kid })}.${b64(claims)}`
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString('base64url')}`
}

/** Stand in for the browser + identity service: on openExternal, post a callback built from the start URL. */
function browserPosts(token: (challenge: string) => Promise<string>, enrollment = 'enrol-token'): void {
  vi.mocked(shell.openExternal).mockImplementation(async (url: string) => {
    const u = new URL(url)
    const port = u.searchParams.get('port')
    const state = u.searchParams.get('state')!
    const body = new URLSearchParams({ state, token: await token(u.searchParams.get('challenge')!), enrollment })
    setTimeout(() => {
      void fetch(`http://127.0.0.1:${port}/callback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      })
    }, 0)
  })
}

describe('VibeApps sign-in through auth.ts', () => {
  let ud: string

  beforeEach(() => {
    ud = mkdtempSync(join(tmpdir(), 'asktoto-auth-vibeapps-'))
    vi.mocked(app.getPath).mockImplementation((n: string) => (n === 'userData' ? ud : join(ud, n)))
    for (const k of ENV) delete process.env[k]
    process.env.METIS_IDENTITY_URL = 'https://vibeapps.example.test/run/metis/'
    process.env.METIS_IDENTITY_PUBLIC_KEYS = PUBLIC
    process.env.METIS_IDENTITY_ISSUER = 'metis-identity/metis'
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

  it('resolves the VibeApps policy ahead of an Entra config', () => {
    process.env.AZURE_CLIENT_ID = 'entra-client'
    expect(readConfig()).toEqual({ clientId: VIBEAPPS_CLIENT_ID, tenantId: TENANT, allowedDomain: 'mantu.test' })
    expect(authStatus()).toMatchObject({ configured: true, signedIn: false, domain: 'mantu.test', provider: 'vibeapps' })
    delete process.env.METIS_IDENTITY_URL
    process.env.AZURE_CLIENT_ID = 'entra-client'
    expect(authStatus().provider).toBe('entra')
  })

  it('reads an identity block from admin-trusted policy, never from the user-writable managed-config file', () => {
    const identity = {
      url: 'https://vibeapps.example.test/run/metis/',
      publicKeys: [PUBLIC],
      issuer: 'metis-identity/metis',
      tenantId: TENANT,
      allowedDomain: 'mantu.test'
    }
    for (const k of ['METIS_IDENTITY_URL', 'METIS_IDENTITY_PUBLIC_KEYS', 'METIS_IDENTITY_ISSUER']) delete process.env[k]
    process.env.AZURE_CLIENT_ID = 'entra-client'

    // A user-writable file must not replace the Entra policy with a key its writer holds.
    writeFileSync(join(ud, 'managed-config.json'), JSON.stringify({ identity }))
    expect(readConfig()?.clientId).toBe('entra-client')

    vi.mocked(readTrustedAdminManaged).mockReturnValue(JSON.stringify({ identity }))
    expect(readConfig()?.clientId).toBe(VIBEAPPS_CLIENT_ID)
    vi.mocked(readTrustedAdminManaged).mockReturnValue(null)
  })

  it('signs in through the identity service and opens the session every gate reads', async () => {
    browserPosts((challenge) => mint(challenge))
    const result = await signIn()
    expect(result).toEqual({ ok: true, configured: true, email: 'sam.lee@mantu.test' })
    expect(vi.mocked(shell.openExternal).mock.calls[0][0]).toMatch(
      /^https:\/\/vibeapps\.example\.test\/run\/metis\/auth\/desktop\/start\?/
    )
    expect(authStatus()).toMatchObject({ signedIn: true, email: 'sam.lee@mantu.test', name: 'Sam Lee' })
    expect(requireAuth()).toBe(true)
  })

  it('has no Microsoft Graph access behind a VibeApps session', async () => {
    browserPosts((challenge) => mint(challenge))
    await signIn()
    expect(await getGraphTokenOutcome(['User.Read'])).toEqual({ ok: false, reason: 'not_configured' })
  })

  it('hands the enrolment token and its verifier to Operator enrolment once, and drops it on sign-out', async () => {
    browserPosts((challenge) => mint(challenge))
    await signIn()
    const first = await getEnrollmentIdToken()
    expect(first?.idToken).toBe('enrol-token')
    expect(first?.pkceVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(await getEnrollmentIdToken()).toBeNull()

    await signIn()
    signOut()
    expect(await getEnrollmentIdToken()).toBeNull()
  })

  it('refuses a token from another tenant with the copy the sign-in wall expects, and stays signed out', async () => {
    browserPosts((challenge) => mint(challenge, { tid: 'aaaaaaaa-0000-4000-8000-00000000c0de' }))
    expect(await signIn()).toEqual({ ok: false, configured: true, error: 'That account is outside your organization.' })
    expect(authStatus().signedIn).toBe(false)
  })

  it('refuses a degraded-mode token unless METIS_IDENTITY_ALLOW_UNVERIFIED is set', async () => {
    // The previous test's refusal armed the module's sign-in backoff; step past it so this refusal is the verifier's.
    const realNow = Date.now.bind(Date)
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 10 * 60 * 1000)
    browserPosts((challenge) => mint(challenge, { trust: 'unverified' }))
    expect(await signIn()).toEqual({
      ok: false,
      configured: true,
      error: 'Métis could not verify this sign-in. Try again, and contact IT if it keeps failing.'
    })
    expect(authStatus().signedIn).toBe(false)

    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 20 * 60 * 1000)
    process.env.METIS_IDENTITY_ALLOW_UNVERIFIED = '1'
    expect((await signIn()).ok).toBe(true)
  })
})
