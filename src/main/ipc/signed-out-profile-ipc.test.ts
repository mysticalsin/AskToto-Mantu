/**
 * BUG-H-T503-001. A signed-out or replaced profile must not delete a member-licence cache
 * that belongs to the profile it replaced. The original unconfigured profile keeps the
 * requireAuth pass-through. Dust keychain probes are not part of this gate (channel gone).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { MemberLicenseStatus } from '@shared/license-types'
import { registerSignedOutProfileIpc, type SignedOutProfileIpcDeps } from './signed-out-profile-ipc'

vi.mock('electron')
vi.mock('../logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }
}))
vi.mock('../win-security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../win-security')>()
  return { ...actual, readTrustedAdminManaged: vi.fn(() => null) }
})

type Handler = (event: unknown, ...args: unknown[]) => unknown

const STATUS = { state: 'unlicensed' } as MemberLicenseStatus
const LICENSED = { state: 'licensed', orgId: 'profile-a' } as MemberLicenseStatus

function setup(over: Partial<SignedOutProfileIpcDeps> = {}) {
  const handlers = new Map<string, Handler>()
  const deps: SignedOutProfileIpcDeps = {
    ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as Handler) },
    assertMainWindow: vi.fn(),
    requireAuth: () => true,
    signedIn: () => false,
    profileBoundary: () => 0,
    deactivateMemberLicense: vi.fn(() => LICENSED),
    memberLicenseStatus: vi.fn(() => STATUS),
    ...over
  }
  registerSignedOutProfileIpc(deps)
  return { handlers, deps }
}

describe('signed-out profile IPC', () => {
  it('refuses a sender that is not the main window before any side effect', () => {
    const { handlers, deps } = setup({
      assertMainWindow: () => {
        throw new Error('Untrusted sender')
      }
    })
    expect(() => handlers.get(IPC.memberLicenseDeactivate)?.({})).toThrow('Untrusted sender')
    expect(deps.deactivateMemberLicense).not.toHaveBeenCalled()
    expect(deps.memberLicenseStatus).not.toHaveBeenCalled()
  })

  it('keeps the unconfigured original profile on the requireAuth pass-through', () => {
    const { handlers, deps } = setup()
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(LICENSED)
    expect(deps.deactivateMemberLicense).toHaveBeenCalledOnce()
  })

  it('fails closed when requireAuth is false, before licence deletion', () => {
    const { handlers, deps } = setup({ requireAuth: () => false, signedIn: () => false })
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(STATUS)
    expect(deps.deactivateMemberLicense).not.toHaveBeenCalled()
    expect(deps.memberLicenseStatus).toHaveBeenCalledOnce()
  })

  it('reloads during requireAuth and then fails closed for a signed-out replacement profile', () => {
    let signedIn = true
    let boundary = 0
    const { handlers, deps } = setup({
      requireAuth: () => {
        signedIn = false
        boundary = 1
        return true
      },
      signedIn: () => signedIn,
      profileBoundary: () => boundary
    })
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(STATUS)
    expect(deps.deactivateMemberLicense).not.toHaveBeenCalled()
  })

  it('AC-1: replaced profile gets a status and keeps the licence cache', () => {
    const root = mkdtempSync(join(tmpdir(), 'asktoto-licence-cache-'))
    const cache = join(root, 'member-license-cache.json')
    writeFileSync(cache, '{"org":"profile-a"}', { mode: 0o600 })
    let boundary = 0
    const requireAuth = vi.fn(() => {
      throw new Error('requireAuth side effect')
    })
    const { handlers, deps } = setup({
      requireAuth,
      signedIn: () => false,
      profileBoundary: () => boundary,
      deactivateMemberLicense: vi.fn(() => {
        rmSync(cache)
        return LICENSED
      }),
      memberLicenseStatus: () => STATUS
    })
    boundary = 1
    try {
      expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(STATUS)
      expect(existsSync(cache)).toBe(true)
      expect(readFileSync(cache, 'utf8')).toContain('profile-a')
      expect(deps.deactivateMemberLicense).not.toHaveBeenCalled()
      expect(requireAuth).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('allows the replacement profile once it has its own session', () => {
    let signedIn = false
    let boundary = 0
    const { handlers, deps } = setup({
      requireAuth: () => true,
      signedIn: () => signedIn,
      profileBoundary: () => boundary
    })
    boundary = 1
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(STATUS)
    signedIn = true
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(LICENSED)
    expect(deps.deactivateMemberLicense).toHaveBeenCalledOnce()
  })

  it('does not delete the cache when requireAuth throws', () => {
    const root = mkdtempSync(join(tmpdir(), 'asktoto-licence-throw-'))
    const cache = join(root, 'member-license-cache.json')
    writeFileSync(cache, '{"org":"profile-a"}')
    const { handlers } = setup({
      requireAuth: () => {
        throw new Error('auth reload failed')
      },
      deactivateMemberLicense: vi.fn(() => {
        rmSync(cache)
        return LICENSED
      })
    })
    try {
      expect(() => handlers.get(IPC.memberLicenseDeactivate)?.({})).toThrow('auth reload failed')
      expect(existsSync(cache)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('treats a non-finite boundary as a mismatch and keeps the cache', () => {
    const { handlers, deps } = setup({
      profileBoundary: () => Number.NaN,
      requireAuth: () => {
        throw new Error('must not run')
      }
    })
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(STATUS)
    expect(deps.deactivateMemberLicense).not.toHaveBeenCalled()
  })

  it('refuses a second in-flight call once the boundary moves', () => {
    let boundary = 0
    let calls = 0
    const { handlers, deps } = setup({
      requireAuth: () => {
        calls += 1
        if (calls === 1) return true
        boundary = 2
        return true
      },
      signedIn: () => calls < 2,
      profileBoundary: () => boundary
    })
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(LICENSED)
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(STATUS)
    expect(deps.deactivateMemberLicense).toHaveBeenCalledOnce()
  })
})

describe('signed-out second profile against the auth module', () => {
  const TENANT = '00000000-0000-4000-8000-00000000c0de'
  let root: string
  let profile: string
  let auth: typeof import('../auth')
  let encrypt: (plain: string) => Buffer

  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers()
    root = mkdtempSync(join(tmpdir(), 'asktoto-signed-out-profile-'))
    profile = join(root, 'profile-a')
    mkdirSync(profile)
    const electron = await import('electron')
    vi.mocked(electron.app.getPath).mockImplementation((name) => (name === 'userData' ? profile : join(profile, name)))
    delete process.env.AZURE_CLIENT_ID
    delete process.env.AZURE_TENANT_ID
    delete process.env.ASKTOTO_ALLOWED_DOMAIN
    delete process.env.ASKTOTO_REQUIRE_AUTH
    const { encryptSecret } = await import('../secrets')
    encrypt = encryptSecret
    writeSession(profile, 'profile-a@example.com', TENANT, encrypt)
    auth = await import('../auth')
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  })

  function register(deactivate: ReturnType<typeof vi.fn>) {
    const handlers = new Map<string, Handler>()
    const seenStatusProfiles: string[] = []
    registerSignedOutProfileIpc({
      ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as Handler) },
      assertMainWindow: vi.fn(),
      requireAuth: () => auth.requireAuth(),
      signedIn: () => auth.authStatus().signedIn,
      profileBoundary: () => auth.authProfileBoundary(),
      deactivateMemberLicense: deactivate as SignedOutProfileIpcDeps['deactivateMemberLicense'],
      memberLicenseStatus: () => {
        seenStatusProfiles.push(profile)
        return { ...STATUS, orgId: profile }
      }
    })
    return { handlers, seenStatusProfiles }
  }

  it('does not leak profile A into a signed-out profile B, then accepts profile C after its own session', () => {
    const deactivate = vi.fn(() => LICENSED)
    const { handlers, seenStatusProfiles } = register(deactivate)

    expect(auth.authStatus().email).toBe('profile-a@example.com')
    expect(auth.authProfileBoundary()).toBe(0)
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(LICENSED)

    const opened = auth.authProfileBoundary()
    profile = join(root, 'profile-b')
    mkdirSync(profile)
    auth.authStatus()
    expect(auth.authStatus().signedIn).toBe(false)
    expect(auth.authStatus().email).toBeUndefined()
    expect(auth.requireAuth()).toBe(true)
    expect(auth.authProfileBoundary()).toBeGreaterThan(opened)

    deactivate.mockClear()
    const deactivated = handlers.get(IPC.memberLicenseDeactivate)?.({})
    expect(deactivated).toMatchObject({ state: 'unlicensed', orgId: profile })
    expect(deactivate).not.toHaveBeenCalled()
    expect(seenStatusProfiles.at(-1)).toBe(profile)
    // The last folder only: the random part of the test folder can itself contain "profile-a".
    expect(basename(String((deactivated as { orgId?: string }).orgId))).toBe('profile-b')

    const profileC = join(root, 'profile-c')
    mkdirSync(profileC)
    writeSession(profileC, 'profile-c@example.com', TENANT, encrypt)
    profile = profileC
    expect(auth.authStatus().email).toBe('profile-c@example.com')
    expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(LICENSED)
    expect(deactivate).toHaveBeenCalledOnce()
  })

  it('does not advance the profile boundary on sign-out', () => {
    expect(auth.authProfileBoundary()).toBe(0)
    auth.signOut()
    expect(auth.authProfileBoundary()).toBe(0)
    expect(auth.authStatus().signedIn).toBe(false)
  })

  it('bumps the boundary once per path change, including a second synthetic directory', () => {
    auth.authStatus()
    expect(auth.authProfileBoundary()).toBe(0)
    const first = auth.authProfileBoundary()
    profile = join(root, 'profile-win')
    mkdirSync(profile)
    auth.authStatus()
    const afterFirst = auth.authProfileBoundary()
    expect(afterFirst).toBe(first + 1)
    auth.authStatus()
    expect(auth.authProfileBoundary()).toBe(afterFirst)
    profile = join(root, 'profile-posix')
    mkdirSync(profile)
    auth.authStatus()
    expect(auth.authProfileBoundary()).toBe(afterFirst + 1)
  })
})

function writeSession(
  dir: string,
  email: string,
  tid: string,
  encryptSecret: (plain: string) => Buffer | string
): void {
  writeFileSync(
    join(dir, 'auth-session.bin'),
    encryptSecret(
      JSON.stringify({
        email,
        name: 'Synthetic Profile',
        domain: 'example.com',
        tid,
        at: Date.now()
      })
    ),
    { mode: 0o600 }
  )
}
