import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./win-security')>()
  return {
    ...actual,
    readTrustedAdminManaged: vi.fn((): string | null => null)
  }
})
// The allowNoSso cells use ASKTOTO_ALLOW_NO_SSO=1, which counts only for a scripted harness launch with the Node
// inspector live (auth-enforcement.ts). Model that launch, so the cells keep meaning "the opt-out is in force".
vi.mock('node:inspector', () => ({ url: (): string => 'ws://127.0.0.1:9229/harness' }))

const GUID = '00000000-0000-4000-8000-00000000c0de'
const ENV = [
  'AZURE_CLIENT_ID',
  'AZURE_TENANT_ID',
  'ASKTOTO_ALLOWED_DOMAIN',
  'ASKTOTO_REQUIRE_AUTH',
  'ASKTOTO_ALLOW_NO_SSO'
] as const

interface Cell {
  enforced: boolean
  sticky: boolean
  configured: boolean
  allowNoSso: boolean
  signedIn: boolean
}

function matrix(): Cell[] {
  const cells: Cell[] = []
  for (const enforced of [false, true]) {
    for (const sticky of [false, true]) {
      for (const configured of [false, true]) {
        for (const allowNoSso of [false, true]) {
          for (const signedIn of [false, true]) cells.push({ enforced, sticky, configured, allowNoSso, signedIn })
        }
      }
    }
  }
  return cells
}

function expectedAllowed(cell: Cell): boolean {
  if (cell.enforced || cell.sticky) return cell.signedIn
  if (!cell.configured) return cell.allowNoSso || cell.signedIn
  return cell.signedIn
}

function expectedEnforced(cell: Cell): boolean {
  return cell.enforced || cell.sticky || (!cell.configured && !cell.allowNoSso)
}

describe('INV-35 sign-in wall agrees with requireAuth', () => {
  const dirs: string[] = []
  let saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
  })

  afterEach(async () => {
    vi.clearAllTimers()
    vi.useRealTimers()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    for (const key of ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    const win = await import('./win-security')
    vi.mocked(win.readTrustedAdminManaged).mockReturnValue(null)
    vi.restoreAllMocks()
  })

  async function loadAuth(): Promise<typeof import('./auth')> {
    vi.resetModules()
    saved = {}
    for (const key of ENV) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    const electron = await import('electron')
    ;(electron.app as { isPackaged?: boolean }).isPackaged = true
    return import('./auth')
  }

  async function apply(cell: Cell): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'asktoto-inv-d-wall-'))
    dirs.push(dir)
    const electron = await import('electron')
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? dir : join(dir, name)
    )
    ;(electron.app as { isPackaged?: boolean }).isPackaged = true
    for (const key of ENV) delete process.env[key]
    const win = await import('./win-security')
    const azure = { clientId: 'client-id', tenantId: GUID, allowedDomain: 'example.com' }
    vi.mocked(win.readTrustedAdminManaged).mockReturnValue(cell.configured ? JSON.stringify({ azure }) : null)
    if (cell.enforced) process.env.ASKTOTO_REQUIRE_AUTH = '1'
    if (cell.allowNoSso) process.env.ASKTOTO_ALLOW_NO_SSO = '1'
    if (cell.sticky) writeFileSync(join(dir, 'auth-configured.flag'), '1', { mode: 0o600 })
    if (cell.signedIn) {
      // Packaged reads go through safeStorage. The file-key envelope is skipped when isPackaged is set.
      const { safeStorage } = electron
      const session = { email: 'user@example.com', name: 'Fixture', domain: 'example.com', tid: GUID, at: Date.now() }
      writeFileSync(join(dir, 'auth-session.bin'), safeStorage.encryptString(JSON.stringify(session)), { mode: 0o600 })
    }
    return dir
  }

  it('INV-35 wall agrees with requireAuth checked to bound 32', async () => {
    const auth = await loadAuth()
    expect(matrix()).toHaveLength(32)
    for (const cell of matrix()) {
      await apply(cell)
      const status = auth.authStatus()
      const allowed = auth.requireAuth()
      const wallUp = !status.signedIn && (status.configured || status.enforced)
      const label = JSON.stringify(cell)
      expect(status.configured, label).toBe(cell.configured)
      expect(status.signedIn, label).toBe(cell.signedIn)
      expect(status.enforced, label).toBe(expectedEnforced(cell))
      expect(allowed, label).toBe(expectedAllowed(cell))
      expect(wallUp, label).toBe(!allowed)
    }
  })

  it('unpackaged dev with no SSO still passes privileged IPC', async () => {
    const auth = await loadAuth()
    await apply({ enforced: false, sticky: false, configured: false, allowNoSso: false, signedIn: false })
    const electron = await import('electron')
    ;(electron.app as { isPackaged?: boolean }).isPackaged = false
    const status = auth.authStatus()
    expect(status.configured).toBe(false)
    expect(status.enforced).toBe(false)
    expect(auth.requireAuth()).toBe(true)
  })

  it('bug class F-01 packaged build with no SSO does not pass privileged IPC', async () => {
    const auth = await loadAuth()
    await apply({ enforced: false, sticky: false, configured: false, allowNoSso: false, signedIn: false })
    const status = auth.authStatus()
    expect(status.configured).toBe(false)
    expect(status.signedIn).toBe(false)
    expect(status.enforced).toBe(true)
    expect(auth.requireAuth()).toBe(false)
    expect(await auth.signIn()).toMatchObject({ ok: false, configured: false })
  })

  it('bug class MQA-066 enforced-but-unconfigured bootstrap stays reachable until sticky', async () => {
    const auth = await loadAuth()
    await apply({ enforced: true, sticky: false, configured: false, allowNoSso: false, signedIn: false })
    expect(auth.authStatus().enforced).toBe(true)
    expect(auth.requireAuth()).toBe(false)
    expect(auth.ssoBootstrapAllowed()).toBe(true)
    await apply({ enforced: true, sticky: true, configured: false, allowNoSso: false, signedIn: false })
    expect(auth.ssoBootstrapAllowed()).toBe(false)
    await apply({ enforced: false, sticky: false, configured: false, allowNoSso: false, signedIn: false })
    expect(auth.ssoBootstrapAllowed()).toBe(false)
  })

  it('INV-34 readConfig ignores per-user azure and an unusable admin block', async () => {
    const auth = await loadAuth()
    const dir = await apply({ enforced: false, sticky: false, configured: false, allowNoSso: false, signedIn: false })
    const { getSettings, setSettings } = await import('./store')
    setSettings({
      azureClientId: 'settings-client',
      azureTenantId: GUID,
      azureAllowedDomain: 'settings.example'
    })
    const userGuid = '00000000-0000-4000-8000-0000000000b1'
    writeFileSync(
      join(dir, 'managed-config.json'),
      JSON.stringify({ azure: { clientId: 'user-client', tenantId: userGuid, allowedDomain: 'user.example' } })
    )
    const win = await import('./win-security')
    vi.mocked(win.readTrustedAdminManaged).mockReturnValue(JSON.stringify({ azure: { clientId: 'only-client' } }))
    expect(auth.readConfig()).toEqual({
      clientId: 'settings-client',
      tenantId: GUID,
      allowedDomain: 'settings.example'
    })
    rmSync(join(dir, 'managed-config.json'))
    vi.mocked(win.readTrustedAdminManaged).mockReturnValue(
      JSON.stringify({ azure: { clientId: 'abc', tenantId: 'not-a-guid', allowedDomain: 'example.com' } })
    )
    expect(auth.readConfig()).toEqual({
      clientId: 'settings-client',
      tenantId: GUID,
      allowedDomain: 'settings.example'
    })
    expect(getSettings().azureClientId).toBe('settings-client')
    process.env.AZURE_CLIENT_ID = 'env-client'
    process.env.AZURE_TENANT_ID = '00000000-0000-4000-8000-0000000000e1'
    process.env.ASKTOTO_ALLOWED_DOMAIN = 'env.example'
    expect(auth.readConfig()?.clientId).toBe('settings-client')
    const electron = await import('electron')
    ;(electron.app as { isPackaged?: boolean }).isPackaged = false
    expect(auth.readConfig()).toEqual({
      clientId: 'env-client',
      tenantId: '00000000-0000-4000-8000-0000000000e1',
      allowedDomain: 'env.example'
    })
  })

  it('bug class MQA-107 resetSelfServeSso stays shut while sticky and clears only a self-serve brick', async () => {
    const auth = await loadAuth()
    const dir = await apply({ enforced: false, sticky: true, configured: false, allowNoSso: true, signedIn: false })
    const { getSettings, setSettings } = await import('./store')
    setSettings({
      azureClientId: 'settings-client',
      azureTenantId: GUID,
      azureAllowedDomain: 'settings.example'
    })
    expect(auth.resetSelfServeSso()).toBe(false)
    expect(getSettings().azureTenantId).toBe(GUID)
    rmSync(join(dir, 'auth-configured.flag'))
    expect(auth.resetSelfServeSso()).toBe(true)
    expect(getSettings().azureClientId).toBe('')
    expect(getSettings().azureTenantId).toBe('')
    expect(getSettings().azureAllowedDomain).toBe('')
  })
})
