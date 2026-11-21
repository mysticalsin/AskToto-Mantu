/**
 * MB-2: an admin or env requireAuth, or a configured tenant, wins over Skip.
 * A skipped seat still writes an audit line attributed as skipped-sso.
 * A saved skipped profile hits the sign-in wall once the temporary flag is false.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { auditLogPath } from './logger'

vi.mock('electron')
vi.mock('./win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./win-security')>()
  return { ...actual, readTrustedAdminManaged: vi.fn((): string | null => null) }
})

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']

describe('temporary skip loses to an org lock', () => {
  let userData: string
  let saved: Record<string, string | undefined>

  beforeEach(() => {
    vi.resetModules()
    userData = mkdtempSync(join(tmpdir(), 'metis-skip-org-'))
    saved = {}
    for (const key of ENV) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  async function load(isPackaged: boolean, admin: string | null = null) {
    const electron = await import('electron')
    const winSecurity = await import('./win-security')
    ;(winSecurity.readTrustedAdminManaged as ReturnType<typeof vi.fn>).mockReturnValue(admin)
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    ;(electron.app as { isPackaged?: boolean }).isPackaged = isPackaged
    const auth = await import('./auth')
    const store = await import('./store')
    const skip = await import('./temporary-sso-skip')
    store.setSettings({
      microsoftAuth: 'skipped',
      profile: { name: 'Ada Example', role: '', company: '', resume: '', jobDescription: '', notes: '' }
    })
    return { auth, skip }
  }

  it('an env requireAuth wins over a skipped seat', async () => {
    process.env.ASKTOTO_REQUIRE_AUTH = '1'
    const { auth } = await load(true)
    expect(auth.authStatus().orgLock).toBe(true)
    expect(auth.requireAuth()).toBe(false)
  })

  it('an admin requireAuth wins over a skipped seat', async () => {
    const { auth } = await load(true, JSON.stringify({ requireAuth: true }))
    expect(auth.authStatus().orgLock).toBe(true)
    expect(auth.requireAuth()).toBe(false)
  })

  it('a configured tenant wins over a skipped seat', async () => {
    process.env.AZURE_CLIENT_ID = 'client-id'
    process.env.AZURE_TENANT_ID = TENANT
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'mantu.com'
    const { auth } = await load(false)
    expect(auth.authStatus().configured).toBe(true)
    expect(auth.authStatus().orgLock).toBe(true)
    expect(auth.requireAuth()).toBe(false)
  })

  it('writes an audit event attributed as skipped-sso', async () => {
    const { skip } = await load(false)
    expect(skip.applyTemporarySsoSkip('Ada Example')).toEqual({ ok: true })
    const lines = readFileSync(auditLogPath(), 'utf8')
      .split('\n')
      .filter((line) => line.includes('skipped-sso'))
    expect(lines.length).toBeGreaterThan(0)
    const record = JSON.parse(lines[lines.length - 1]) as { event: string; attribution?: string }
    expect(record.event).toBe('auth.skip')
    expect(record.attribution).toBe('skipped-sso')
  })
})

