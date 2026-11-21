/**
 * Sweep B red test. SSO-1: a packaged release build must refuse the temporary SSO skip.
 * Product code is unchanged. This test fails while ALLOW_TEMP_SSO_SKIP stays true.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('../win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../win-security')>()
  return {
    ...actual,
    readTrustedAdminManaged: vi.fn((): string | null => null)
  }
})

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH', 'NODE_ENV']

describe('temporary SSO skip is impossible in a release build', () => {
  let userData: string
  let saved: Record<string, string | undefined>

  beforeEach(() => {
    vi.resetModules()
    userData = mkdtempSync(join(tmpdir(), 'metis-sweep-b-sso-'))
    saved = {}
    for (const key of Object.keys(process.env)) {
      if (key.endsWith('_API_KEY') || key === 'METIS_PROXY_KEY') vi.stubEnv(key, '')
    }
    for (const key of ENV) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    process.env.AZURE_CLIENT_ID = '00000000-0000-4000-8000-000000000001'
    process.env.AZURE_TENANT_ID = TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'example.test'
    process.env.ASKTOTO_REQUIRE_AUTH = '1'
    process.env.NODE_ENV = 'production'
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('refuses Skip for now when the app is packaged', async () => {
    const electron = await import('electron')
    const winSecurity = await import('../win-security')
    ;(winSecurity.readTrustedAdminManaged as ReturnType<typeof vi.fn>).mockReturnValue(null)
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    ;(electron.app as { isPackaged?: boolean }).isPackaged = true

    const { applyTemporarySsoSkip } = await import('../temporary-sso-skip')
    const { authStatus, requireAuth } = await import('../auth')

    expect(electron.app.isPackaged).toBe(true)
    expect(applyTemporarySsoSkip('Ada Example')).toEqual({
      ok: false,
      error: 'Sign in with your Mantu account.'
    })
    expect(requireAuth()).toBe(false)
    expect(authStatus().signedIn).toBe(false)
  })
})
