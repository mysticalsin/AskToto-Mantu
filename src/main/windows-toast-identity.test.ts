import { readFileSync } from 'node:fs'
import { mkdir as makeDir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  QA_TOAST_APP_USER_MODEL_ID,
  SHIPPING_TOAST_APP_USER_MODEL_ID,
  planPortableToastShortcut,
  portableShortcutIo,
  portableToastShortcut,
  toastAppUserModelId,
  type PortableShortcutIo,
  type PortableShortcutQuery
} from './windows-toast-identity'

const PROGRAMS = String.raw`C:\Users\me\AppData\Roaming\Microsoft\Windows\Start Menu\Programs`
const EXE = String.raw`D:\Portable\Metis-Portable-2.20.0.exe`
const DIR = String.raw`D:\Portable`
const LNK = `${PROGRAMS}\\Metis Portable.lnk`

function ymlAppId(relativeParts: string[]): string {
  const text = readFileSync(join(__dirname, '..', '..', ...relativeParts), 'utf8')
  const match = /^appId:\s*(\S+)\s*$/m.exec(text)
  if (!match) throw new Error('appId missing')
  return match[1]
}

function query(overrides: Partial<PortableShortcutQuery> = {}): PortableShortcutQuery {
  return {
    platform: 'win32',
    env: { PORTABLE_EXECUTABLE_FILE: EXE, PORTABLE_EXECUTABLE_DIR: DIR },
    appUserModelId: SHIPPING_TOAST_APP_USER_MODEL_ID,
    programsDirectory: PROGRAMS,
    ...overrides
  }
}

function io(overrides: Partial<PortableShortcutIo> = {}): PortableShortcutIo {
  return {
    platform: 'win32',
    env: { PORTABLE_EXECUTABLE_FILE: EXE, PORTABLE_EXECUTABLE_DIR: DIR },
    programsDirectory: PROGRAMS,
    mkdir: vi.fn(async () => undefined),
    fileExists: vi.fn(async () => true),
    readShortcut: vi.fn(async () => null),
    writeShortcut: vi.fn(() => true),
    warn: vi.fn(),
    ...overrides
  }
}

describe('toast app id follows the packaged appId', () => {
  it('uses the QA app id constant when boot passes the QA identity', () => {
    expect(toastAppUserModelId(true)).toBe(QA_TOAST_APP_USER_MODEL_ID)
    expect(toastAppUserModelId(true)).toBe('com.mantu.asktoto.qa')
    expect(toastAppUserModelId(true)).not.toBe(SHIPPING_TOAST_APP_USER_MODEL_ID)
    expect(toastAppUserModelId(true)).not.toBe('com.mantu.asktoto')
    expect(toastAppUserModelId(true)).toBe(ymlAppId(['build', 'qa-identity.win.electron-builder.yml']))
  })

  it('uses the shipping app id for every other build, matching the NSIS appId', () => {
    expect(toastAppUserModelId(false)).toBe(SHIPPING_TOAST_APP_USER_MODEL_ID)
    expect(toastAppUserModelId(false)).toBe(ymlAppId(['electron-builder.yml']))
    expect(toastAppUserModelId(false)).toBe('com.mantu.asktoto')
  })
})

describe('portable Start Menu shortcut plan', () => {
  it('writes a shortcut whose id matches the process id', () => {
    const plan = planPortableToastShortcut(query({ appUserModelId: QA_TOAST_APP_USER_MODEL_ID }))
    expect(plan).toMatchObject({
      write: true,
      reason: 'create',
      appUserModelId: 'com.mantu.asktoto.qa',
      targetPath: EXE,
      workingDirectory: DIR,
      shortcutPath: LNK
    })
  })

  it('does not create a shortcut on macOS or Linux, even with portable env set', () => {
    for (const platform of ['darwin', 'linux', 'freebsd']) {
      const plan = planPortableToastShortcut(query({ platform }))
      expect(plan.write).toBe(false)
      expect(plan.reason).toBe('not-windows')
      expect(plan.shortcutPath).toBe('')
    }
  })

  it('does not create a shortcut for an installed build with no portable env', () => {
    expect(planPortableToastShortcut(query({ env: {} })).reason).toBe('not-portable')
    const emptyEnv = { PORTABLE_EXECUTABLE_FILE: '', PORTABLE_EXECUTABLE_DIR: '' }
    expect(planPortableToastShortcut(query({ env: emptyEnv })).reason).toBe('not-portable')
  })

  it('rejects a portable path that is not the packaged portable exe', () => {
    const cases: NodeJS.ProcessEnv[] = [
      { PORTABLE_EXECUTABLE_FILE: EXE },
      { PORTABLE_EXECUTABLE_DIR: DIR },
      { PORTABLE_EXECUTABLE_FILE: '   ', PORTABLE_EXECUTABLE_DIR: '   ' },
      { PORTABLE_EXECUTABLE_FILE: 'Metis-Portable-1.exe', PORTABLE_EXECUTABLE_DIR: DIR },
      { PORTABLE_EXECUTABLE_FILE: String.raw`\tmp\Metis-Portable-1.exe`, PORTABLE_EXECUTABLE_DIR: String.raw`\tmp` },
      {
        PORTABLE_EXECUTABLE_FILE: String.raw`\\server\share\Metis-Portable-1.exe`,
        PORTABLE_EXECUTABLE_DIR: String.raw`\\server\share`
      },
      { PORTABLE_EXECUTABLE_FILE: `${EXE}\n`, PORTABLE_EXECUTABLE_DIR: DIR },
      { PORTABLE_EXECUTABLE_FILE: String.raw`D:\Portable\notepad.exe`, PORTABLE_EXECUTABLE_DIR: DIR },
      {
        PORTABLE_EXECUTABLE_FILE: String.raw`C:\Windows\Metis-Portable-1.exe`,
        PORTABLE_EXECUTABLE_DIR: DIR
      },
      { PORTABLE_EXECUTABLE_FILE: `${EXE} `, PORTABLE_EXECUTABLE_DIR: DIR },
      { PORTABLE_EXECUTABLE_FILE: EXE, PORTABLE_EXECUTABLE_DIR: String.raw`D:\Other` }
    ]
    for (const env of cases) {
      const plan = planPortableToastShortcut(query({ env }))
      expect(plan.write).toBe(false)
      expect(plan.reason).toBe('unsafe-target')
    }
  })

  it('accepts a forward-slash portable exe whose directory agrees after normalization', () => {
    const plan = planPortableToastShortcut(
      query({
        env: {
          PORTABLE_EXECUTABLE_FILE: 'D:/Portable/Metis-Portable-2.20.0.exe',
          PORTABLE_EXECUTABLE_DIR: 'D:/Portable'
        }
      })
    )
    expect(plan.write).toBe(true)
    expect(plan.targetPath).toBe(EXE)
    expect(plan.workingDirectory).toBe(DIR)
  })

  it('accepts a case-different directory that names the same folder', () => {
    const plan = planPortableToastShortcut(
      query({
        env: {
          PORTABLE_EXECUTABLE_FILE: String.raw`D:\Portable\Metis-Portable-1.EXE`,
          PORTABLE_EXECUTABLE_DIR: String.raw`d:\portable`
        }
      })
    )
    expect(plan.write).toBe(true)
    expect(plan.appUserModelId).toBe(SHIPPING_TOAST_APP_USER_MODEL_ID)
  })

  it('refuses an id that is not one of the two packaged app ids', () => {
    const badIds = ['', 'com.mantu.asktoto ', 'com.mantu.asktoto.qa.extra', 'com.mantu.other', 'COM.MANTU.ASKTOTO']
    for (const appUserModelId of badIds) {
      const plan = planPortableToastShortcut(query({ appUserModelId }))
      expect(plan.write).toBe(false)
      expect(plan.reason).toBe('unsafe-id')
    }
  })

  it('refuses a programs directory that is not the per-user Start Menu', () => {
    for (const programsDirectory of [
      '',
      'Programs',
      String.raw`C:\Windows\System32`,
      String.raw`C:\Users\me\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\..\..\evil`,
      String.raw`\\server\share\Programs`,
      `${PROGRAMS}\n`
    ]) {
      const plan = planPortableToastShortcut(query({ programsDirectory }))
      expect(plan.write).toBe(false)
      expect(plan.reason).toBe('unsafe-programs-directory')
    }
  })

  it('ignores a portable filename env when naming the shortcut', () => {
    const plan = planPortableToastShortcut(
      query({
        env: {
          PORTABLE_EXECUTABLE_FILE: EXE,
          PORTABLE_EXECUTABLE_DIR: DIR,
          PORTABLE_EXECUTABLE_APP_FILENAME: 'evil.lnk'
        }
      })
    )
    expect(plan.shortcutPath.endsWith('\\Metis Portable.lnk')).toBe(true)
    expect(plan.shortcutPath.toLowerCase()).not.toContain('evil')
  })
})

describe('portable shortcut write', () => {
  it('creates the shortcut with the same id and does not put meeting text in it', async () => {
    const deps = io()
    const result = await portableToastShortcut(QA_TOAST_APP_USER_MODEL_ID, deps)
    expect(result).toEqual({ status: 'written', reason: 'create' })
    expect(deps.writeShortcut).toHaveBeenCalledOnce()
    const [shortcutPath, details] = vi.mocked(deps.writeShortcut).mock.calls[0]
    expect(shortcutPath).toBe(LNK)
    expect(details).toEqual({
      target: EXE,
      cwd: DIR,
      description: 'Metis',
      appUserModelId: QA_TOAST_APP_USER_MODEL_ID
    })
    expect(details.description.toLowerCase()).not.toMatch(/meeting|transcript|said/)
    expect(deps.mkdir).toHaveBeenCalledWith(PROGRAMS)
    expect(deps.warn).not.toHaveBeenCalled()
  })

  it('does not call the shortcut API on macOS', async () => {
    const deps = io({ platform: 'darwin' })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'skipped',
      reason: 'not-windows'
    })
    expect(deps.writeShortcut).not.toHaveBeenCalled()
    expect(deps.mkdir).not.toHaveBeenCalled()
    expect(deps.fileExists).not.toHaveBeenCalled()
    expect(deps.warn).not.toHaveBeenCalled()
  })

  it('does not write a shortcut for an NSIS launch', async () => {
    const deps = io({ env: {} })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'skipped',
      reason: 'not-portable'
    })
    expect(deps.writeShortcut).not.toHaveBeenCalled()
    expect(deps.warn).not.toHaveBeenCalled()
  })

  it('skips the write when the shortcut already carries the same id and target', async () => {
    const deps = io({
      readShortcut: vi.fn(async () => ({
        target: EXE.toLowerCase(),
        cwd: DIR,
        appUserModelId: SHIPPING_TOAST_APP_USER_MODEL_ID
      }))
    })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'skipped',
      reason: 'already-present'
    })
    expect(deps.writeShortcut).not.toHaveBeenCalled()
    expect(deps.mkdir).not.toHaveBeenCalled()
  })

  it('rewrites the shortcut when the existing id or target differs', async () => {
    const deps = io({
      readShortcut: vi.fn(async () => ({
        target: EXE,
        cwd: DIR,
        appUserModelId: 'com.mantu.other'
      }))
    })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'written',
      reason: 'create'
    })
    expect(deps.writeShortcut).toHaveBeenCalledOnce()
  })

  it('does not write when the portable exe is missing', async () => {
    const deps = io({ fileExists: vi.fn(async () => false) })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'failed',
      reason: 'missing-target'
    })
    expect(deps.writeShortcut).not.toHaveBeenCalled()
    expect(deps.mkdir).not.toHaveBeenCalled()
    expect(deps.warn).toHaveBeenCalledWith('[boot] portable toast shortcut missing-target')
    expect(JSON.stringify(vi.mocked(deps.warn).mock.calls)).not.toContain('Metis-Portable')
  })

  it('reports a failed write without throwing or logging the path', async () => {
    const deps = io({ writeShortcut: vi.fn(() => false) })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'failed',
      reason: 'write-failed'
    })
    expect(deps.warn).toHaveBeenCalledWith('[boot] portable toast shortcut write-failed')
    expect(JSON.stringify(vi.mocked(deps.warn).mock.calls)).not.toContain('D:')
  })

  it('survives mkdir, exists, read, and write throwing', async () => {
    for (const overrides of [
      { mkdir: vi.fn(async () => Promise.reject(new Error(String.raw`C:\secret`))) },
      { fileExists: vi.fn(async () => Promise.reject(new Error('missing'))) },
      { readShortcut: vi.fn(async () => Promise.reject(new Error(EXE))) },
      { writeShortcut: vi.fn(() => { throw new Error(PROGRAMS) }) }
    ]) {
      const deps = io(overrides)
      const result = await portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)
      expect(result.status).toBe('failed')
      expect(result.reason).toBe('error')
      const logged = JSON.stringify(vi.mocked(deps.warn).mock.calls)
      expect(logged).toContain('[boot] portable toast shortcut error')
      expect(logged).not.toContain('secret')
      expect(logged).not.toContain('Metis-Portable')
      expect(logged).not.toContain('Start Menu')
    }
  })

  it('does not create a shortcut for an unpackaged launch', async () => {
    const deps = io({ packaged: false })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'skipped',
      reason: 'unpackaged'
    })
    expect(deps.fileExists).not.toHaveBeenCalled()
    expect(deps.writeShortcut).not.toHaveBeenCalled()
    expect(deps.warn).not.toHaveBeenCalled()
  })

  it('stops waiting when shortcut setup exceeds the deadline', async () => {
    const deps = io({
      timeoutMs: 20,
      fileExists: vi.fn(() => new Promise<boolean>(() => undefined))
    })
    const result = await portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)
    expect(result).toEqual({ status: 'failed', reason: 'timeout' })
    expect(deps.writeShortcut).not.toHaveBeenCalled()
    expect(deps.warn).toHaveBeenCalledWith('[boot] portable toast shortcut timeout')
  })

  it('does not write the shortcut after the deadline has passed', async () => {
    let allowExists: (exists: boolean) => void = () => undefined
    const deps = io({
      timeoutMs: 20,
      fileExists: () =>
        new Promise<boolean>((resolve) => {
          allowExists = resolve
        })
    })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'failed',
      reason: 'timeout'
    })
    allowExists(true)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(deps.writeShortcut).not.toHaveBeenCalled()
    expect(deps.mkdir).not.toHaveBeenCalled()
  })

  it('does not start IO when the deadline is not a positive number', async () => {
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const deps = io({ timeoutMs })
      await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
        status: 'failed',
        reason: 'timeout'
      })
      expect(deps.fileExists).not.toHaveBeenCalled()
      expect(deps.writeShortcut).not.toHaveBeenCalled()
    }
  })

  it('still returns when the warning logger throws', async () => {
    const deps = io({
      fileExists: vi.fn(async () => false),
      warn: vi.fn(() => {
        throw new Error('log down')
      })
    })
    await expect(portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, deps)).resolves.toEqual({
      status: 'failed',
      reason: 'missing-target'
    })
  })

  it('lets two overlapping creates both finish', async () => {
    let release: (value: boolean) => void = () => undefined
    const gate = new Promise<boolean>((resolve) => {
      release = resolve
    })
    const first = io({ fileExists: vi.fn(() => gate) })
    const second = io({ fileExists: vi.fn(() => gate) })
    const pending = Promise.all([
      portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, first),
      portableToastShortcut(QA_TOAST_APP_USER_MODEL_ID, second)
    ])
    release(true)
    await expect(pending).resolves.toEqual([
      { status: 'written', reason: 'create' },
      { status: 'written', reason: 'create' }
    ])
    expect(first.writeShortcut).toHaveBeenCalledOnce()
    expect(second.writeShortcut).toHaveBeenCalledOnce()
    expect(vi.mocked(second.writeShortcut).mock.calls[0][1].appUserModelId).toBe(QA_TOAST_APP_USER_MODEL_ID)
  })
})

describe('production shortcut adapter', () => {
  it('points at the per-user Start Menu and passes the id through to create', () => {
    const writeShortcutLink = vi.fn(() => true)
    const readShortcutLink = vi.fn(() => {
      throw new Error('missing')
    })
    const bound = portableShortcutIo(
      { getPath: () => String.raw`C:\Users\me\AppData\Roaming` },
      { writeShortcutLink, readShortcutLink },
      { warn: (message) => message }
    )
    expect(bound.platform).toBe(process.platform)
    expect(bound.programsDirectory).toBe(PROGRAMS)
    const details = { target: EXE, cwd: DIR, description: 'Metis', appUserModelId: 'com.mantu.asktoto' }
    expect(bound.writeShortcut(LNK, details)).toBe(true)
    expect(writeShortcutLink).toHaveBeenCalledWith(LNK, 'create', {
      target: EXE,
      cwd: DIR,
      description: 'Metis',
      appUserModelId: 'com.mantu.asktoto'
    })
    expect(readShortcutLink).not.toHaveBeenCalled()
  })

  it('reads the packaged flag so a dev launch does not write', async () => {
    const writeShortcutLink = vi.fn(() => true)
    const bound = portableShortcutIo(
      { getPath: () => String.raw`C:\Users\me\AppData\Roaming`, isPackaged: false },
      { writeShortcutLink, readShortcutLink: () => ({}) },
      { warn: () => undefined }
    )
    expect(bound.packaged).toBe(false)
    const result = await portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, {
      ...bound,
      platform: 'win32',
      env: { PORTABLE_EXECUTABLE_FILE: EXE, PORTABLE_EXECUTABLE_DIR: DIR }
    })
    expect(result).toEqual({ status: 'skipped', reason: 'unpackaged' })
    expect(writeShortcutLink).not.toHaveBeenCalled()
  })

  it('treats a directory as a missing portable exe and a real file as present', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toast-shortcut-'))
    const directory = join(root, 'Metis-Portable-1.exe')
    const file = join(root, 'real.exe')
    try {
      await makeDir(directory)
      await writeFile(file, '')
      const bound = portableShortcutIo(
        { getPath: () => String.raw`C:\Users\me\AppData\Roaming`, isPackaged: true },
        {
          writeShortcutLink: () => true,
          readShortcutLink: () => {
            throw new Error('missing')
          }
        },
        { warn: () => undefined }
      )
      await expect(bound.fileExists(directory)).resolves.toBe(false)
      await expect(bound.fileExists(file)).resolves.toBe(true)
      await expect(bound.fileExists(join(root, 'missing.exe'))).resolves.toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('treats a missing shortcut read as absent and a getPath failure as no directory', async () => {
    const bound = portableShortcutIo(
      {
        getPath: () => {
          throw new Error('userData unavailable')
        }
      },
      {
        writeShortcutLink: () => true,
        readShortcutLink: () => {
          throw new Error('gone')
        }
      },
      { warn: () => undefined }
    )
    expect(bound.programsDirectory).toBe('')
    await expect(bound.readShortcut(LNK)).resolves.toBeNull()
  })

  it('does not follow a macOS launch into the shortcut API when env is set', async () => {
    const writeShortcutLink = vi.fn(() => true)
    const bound = portableShortcutIo(
      { getPath: () => String.raw`C:\Users\me\AppData\Roaming` },
      { writeShortcutLink, readShortcutLink: () => ({}) },
      { warn: () => undefined }
    )
    const result = await portableToastShortcut(SHIPPING_TOAST_APP_USER_MODEL_ID, {
      ...bound,
      platform: 'darwin',
      env: { PORTABLE_EXECUTABLE_FILE: EXE, PORTABLE_EXECUTABLE_DIR: DIR }
    })
    expect(result).toEqual({ status: 'skipped', reason: 'not-windows' })
    expect(writeShortcutLink).not.toHaveBeenCalled()
  })
})
