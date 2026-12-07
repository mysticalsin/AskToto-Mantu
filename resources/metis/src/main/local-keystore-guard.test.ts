import { execFile, execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')

const touches = vi.hoisted(() => ({ safeStorage: 0, security: 0, dust: 0 }))
/** Existing cases are packaged QA-identity launches. Production refusal sets this false before import. */
const qaBuild = vi.hoisted(() => ({ identity: true }))

function useQaIdentity(): void {
  vi.doMock('./qa-identity', () => ({
    QA_IDENTITY_BUILD: qaBuild.identity,
    installQaFaultHook(): void {
      /* the guard tests never raise the QA fault */
    }
  }))
}

function isSecurityBin(file: unknown): boolean {
  const name = String(file)
  return name === 'security' || name.endsWith('/usr/bin/security') || name.endsWith('\\security')
}

function isDustBin(file: unknown): boolean {
  const name = String(file)
  return name === 'dust' || name.endsWith('/dust') || name.endsWith('\\dust') || name.endsWith('/dust.cmd')
}

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const note = (file: unknown): void => {
    if (isSecurityBin(file)) touches.security += 1
    if (isDustBin(file)) touches.dust += 1
  }
  const blocked = (file: string, rest: unknown[]): boolean => {
    note(file)
    return isSecurityBin(file) || isDustBin(file)
  }
  return {
    ...actual,
    execFile: ((file: string, ...rest: unknown[]) => {
      if (blocked(file, rest)) {
        const cb = rest.find((item) => typeof item === 'function') as ((err: Error) => void) | undefined
        cb?.(Object.assign(new Error('blocked'), { status: 44 }))
        return undefined
      }
      return actual.execFile(file, ...(rest as []))
    }) as typeof execFile,
    execFileSync: ((file: string, ...rest: unknown[]) => {
      if (blocked(file, rest)) {
        throw Object.assign(new Error('blocked'), { status: 44 })
      }
      return actual.execFileSync(file, ...(rest as []))
    }) as typeof execFileSync,
    spawn: ((file: string, ...rest: unknown[]) => {
      if (blocked(file, rest)) {
        const child = actual.spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
        return child
      }
      return actual.spawn(file, ...(rest as []))
    }) as typeof spawn
  }
})

describe('local keystore guard', () => {
  let userData: string
  let home: string
  let electron: typeof import('electron')
  const platform = process.platform
  const oldHome = process.env.HOME
  const oldPath = process.env.PATH

  beforeEach(async () => {
    qaBuild.identity = true
    vi.resetModules()
    useQaIdentity()
    touches.safeStorage = 0
    touches.security = 0
    touches.dust = 0
    userData = mkdtempSync(join(tmpdir(), 'asktoto-keystore-guard-'))
    home = mkdtempSync(join(tmpdir(), 'asktoto-keystore-home-'))
    mkdirSync(join(userData, 'temp'), { recursive: true })
    mkdirSync(join(home, '.local', 'bin'), { recursive: true })
    const dust = join(home, '.local', 'bin', 'dust')
    writeFileSync(dust, '#!/bin/sh\nexit 0\n')
    chmodSync(dust, 0o755)
    process.env.HOME = home
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    process.env.ASKTOTO_USERDATA = userData
    process.env.ASKTOTO_MAC_KEYCHAIN_KEY = '1'
    electron = await import('electron')
    ;(electron.app as unknown as { setPath?: ReturnType<typeof vi.fn> }).setPath = vi.fn()
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => join(userData, name))
    for (const fn of ['isEncryptionAvailable', 'encryptString', 'decryptString'] as const) {
      const spy = vi.mocked(electron.safeStorage[fn])
      const impl = spy.getMockImplementation()
      spy.mockImplementation(((...args: unknown[]) => {
        touches.safeStorage += 1
        return impl?.(...(args as []))
      }) as never)
      spy.mockClear()
    }
    touches.safeStorage = 0
  })

  afterEach(() => {
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    delete process.env.ASKTOTO_USERDATA
    delete process.env.ASKTOTO_MAC_KEYCHAIN_KEY
    process.env.HOME = oldHome
    process.env.PATH = oldPath
    Object.defineProperty(process, 'platform', { value: platform })
    delete (electron.app as { isPackaged?: boolean }).isPackaged
    rmSync(userData, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('counts zero safeStorage, security, and dust spawns, and Open returns refused', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    ;(electron.app as { isPackaged?: boolean }).isPackaged = true
    const { initLogging } = await import('./logger')
    initLogging()
    const { getSettings, setSettings } = await import('./store')
    getSettings()
    setSettings({ onboardingDone: true })
    const { decryptToTemp, decryptMeetingToTempAsync } = await import('./transcripts')
    const meeting = join(userData, 'old-meeting.md')
    const legacy = Buffer.concat([Buffer.from('ATKENC1\n'), Buffer.from('legacy-keychain-body')])
    writeFileSync(meeting, legacy)
    expect(decryptToTemp(meeting)).toBe('refused')
    await expect(decryptMeetingToTempAsync(meeting, legacy)).resolves.toBe('refused')
    const { meetingOpenTarget } = await import('./history-actions')
    const { useStorageForTests } = await import('./infra/storage/meetings-storage')
    useStorageForTests()
    const opened = await meetingOpenTarget(userData, 'old-meeting.md')
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.error).toMatch(/can't be opened/i)
    const { dustCliSignedIn } = await import('./dust-secret-store')
    expect(await dustCliSignedIn()).toBe(false)
    const { dustDetectSignedIn } = await import('./cli-connect')
    const reader = vi.fn(async () => true)
    expect(await dustDetectSignedIn(true, reader)).toBe(false)
    expect(reader).not.toHaveBeenCalled()
    expect(touches.safeStorage).toBe(0)
    expect(touches.security).toBe(0)
    expect(touches.dust).toBe(0)
    expect((electron.app as unknown as { setPath: ReturnType<typeof vi.fn> }).setPath).toHaveBeenCalledWith(
      'logs',
      join(userData, 'logs')
    )
  })

  it('on packaged darwin, does not probe safeStorage before a keychain decrypt', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    ;(electron.app as { isPackaged?: boolean }).isPackaged = true
    touches.safeStorage = 0
    const { isKeychainAvailable } = await import('./secrets')
    const { unwrapWithKeychain } = await import('./infra/security/content-key-wrap')
    expect(isKeychainAvailable()).toBe(false)
    expect(() => unwrapWithKeychain(Buffer.from('legacy-keychain-body'))).toThrow(/refused/i)
    expect(touches.safeStorage).toBe(0)
    expect(touches.security).toBe(0)
  })

  it('treats only the exact string 1 as enabling', async () => {
    process.env.ASKTOTO_LOCAL_KEYSTORE = 'true'
    touches.safeStorage = 0
    const { decryptToTemp } = await import('./transcripts')
    const meeting = join(userData, 'not-one.md')
    writeFileSync(meeting, Buffer.concat([Buffer.from('ATKENC1\n'), Buffer.from('legacy-keychain-body')]))
    expect(decryptToTemp(meeting)).not.toBe('refused')
    expect(touches.safeStorage).toBeGreaterThan(0)
  })
})

describe('local keystore guard — production refuses a planted env', () => {
  let userData: string
  let electron: typeof import('electron')

  beforeEach(async () => {
    qaBuild.identity = false
    vi.resetModules()
    useQaIdentity()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-keystore-guard-prod-'))
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    electron = await import('electron')
    ;(electron.app as { isPackaged?: boolean }).isPackaged = true
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    vi.mocked(electron.safeStorage.isEncryptionAvailable).mockClear()
  })

  afterEach(() => {
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    delete (electron.app as { isPackaged?: boolean }).isPackaged
    qaBuild.identity = true
    rmSync(userData, { recursive: true, force: true })
  })

  it('does not honour ASKTOTO_LOCAL_KEYSTORE=1 and does probe safeStorage', async () => {
    const { localKeystoreEnabled, useFileBackend } = await import('./secrets')
    expect(localKeystoreEnabled()).toBe(false)
    expect(useFileBackend()).toBe(false)
    expect(electron.safeStorage.isEncryptionAvailable).toHaveBeenCalled()
  })
})
