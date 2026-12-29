import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFile, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import {
  LOGIN_SHELL_FALLBACK,
  LOGIN_SHELLS_FILE,
  cachedRead,
  clearLoginShellCacheForTests,
  programDataPath,
  resolveComSpec,
  resolveLoginShell,
  resolveWindowsSystemRootForHost,
  system32Path,
  systemToolEnv,
  type LoginShellIo
} from './windows-system-root'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile), stat: vi.fn(actual.stat) }
})

const REAL_PLATFORM = process.platform
const PIN = 'C:\\Windows\\System32'
// explorer.exe and notepad.exe ship in the Windows directory. Every other tool here ships in System32.
function pinned(root: string, tool: string): string {
  if (tool === 'explorer.exe' || tool === 'notepad.exe') return `${root}\\${tool}`
  return `${root}\\System32\\${tool}`
}
const TOOLS = [
  'WindowsPowerShell\\v1.0\\powershell.exe',
  'icacls.exe',
  'taskkill.exe',
  'cmd.exe',
  'where.exe',
  'tar.exe',
  'explorer.exe',
  'notepad.exe'
] as const

const QUIET_SHELLS: LoginShellIo = {
  readShells: async () => '/bin/bash\n/bin/zsh\n# ignored\n\n',
  stat: async (target) => {
    if (target === '/etc') return { mode: 0o040755, isFile: false }
    if (target === LOGIN_SHELLS_FILE) return { mode: 0o100644, isFile: true }
    if (target === '/bin') return { mode: 0o040755, isFile: false }
    if (target === '/bin/bash' || target === '/bin/zsh') return { mode: 0o100755, isFile: true }
    return undefined
  }
}

function pinWin32(): void {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
})

describe('system32Path', () => {
  it.each([
    ['a planted SystemRoot', { SystemRoot: 'C:\\Users\\Public\\evil' }],
    ['a UNC SystemRoot', { SystemRoot: '\\\\attacker\\share\\Windows' }],
    ['a SystemRoot and windir disagreement', { SystemRoot: 'D:\\Windows', windir: 'C:\\Windows' }]
  ])('%s pins every tool to C:\\Windows\\System32 on win32', (_name, env) => {
    pinWin32()
    for (const tool of TOOLS) {
      expect(system32Path(tool, { env, osHomedir: 'C:\\Users\\someone', loadedModules: [] })).toBe(
        pinned('C:\\Windows', tool)
      )
    }
  })

  it('a consistent D:\\Windows install stays on D:\\Windows\\System32', () => {
    pinWin32()
    const env = { SystemRoot: 'D:\\Windows', windir: 'D:\\Windows', SystemDrive: 'D:' }
    const loadedModules = ['D:\\Windows\\System32\\ntdll.dll']
    for (const tool of TOOLS) {
      expect(system32Path(tool, { env, loadedModules })).toBe(pinned('D:\\Windows', tool))
    }
    expect(system32Path('cmd.exe', { env, osHomedir: 'D:\\Users\\someone', loadedModules: [] })).toBe(
      'D:\\Windows\\System32\\cmd.exe'
    )
  })

  it('a self-consistent D:\\Windows plant is not corroborated by a C: profile or a C: loader', () => {
    pinWin32()
    const env = { SystemRoot: 'D:\\Windows', windir: 'D:\\Windows', SystemDrive: 'D:' }
    expect(system32Path('where.exe', { env, osHomedir: 'C:\\Users\\someone', loadedModules: [] })).toBe(
      `${PIN}\\where.exe`
    )
    const loaded = ['C:\\Windows\\System32\\ntdll.dll']
    expect(system32Path('where.exe', { env, osHomedir: 'D:\\Users\\someone', loadedModules: loaded })).toBe(
      `${PIN}\\where.exe`
    )
  })

  it('a planted HOME cannot corroborate a non-C: root on the live path', () => {
    const saved = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      SystemRoot: process.env.SystemRoot,
      windir: process.env.windir,
      SystemDrive: process.env.SystemDrive
    }
    process.env.HOME = 'D:\\Users\\someone'
    process.env.USERPROFILE = 'D:\\Users\\someone'
    process.env.SystemRoot = 'D:\\Windows'
    process.env.windir = 'D:\\Windows'
    process.env.SystemDrive = 'D:'
    try {
      const accountHome = userInfo().homedir
      expect(accountHome).not.toBe(process.env.HOME)
      const root = resolveWindowsSystemRootForHost(process.env, accountHome)
      expect(system32Path('cmd.exe')).toBe(`${root}\\System32\\cmd.exe`)
      const accountDrive = /^([A-Za-z]):/.exec(accountHome)?.[1]?.toUpperCase()
      if (accountDrive !== 'D') expect(root).toBe('C:\\Windows')
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('rejects a tool name that would escape System32', () => {
    pinWin32()
    expect(() => system32Path('..\\cmd.exe', { env: {}, loadedModules: [] })).toThrow(/refusing system tool name/)
    expect(() => system32Path('where.exe\\..\\..\\Temp\\where.exe', { env: {}, loadedModules: [] })).toThrow(
      /refusing system tool name/
    )
    expect(() => system32Path('', { env: {}, loadedModules: [] })).toThrow(/refusing system tool name/)
  })

  it('keeps explorer.exe and notepad.exe in the Windows directory', () => {
    pinWin32()
    const hints = { env: { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows' }, loadedModules: [] as const }
    expect(system32Path('explorer.exe', hints)).toBe('C:\\Windows\\explorer.exe')
    expect(system32Path('notepad.exe', hints)).toBe('C:\\Windows\\notepad.exe')
    expect(system32Path('cmd.exe', hints)).toBe(`${PIN}\\cmd.exe`)
  })

  it('rejects a tool name with a slash, a drive, a NUL, or a trailing space', () => {
    pinWin32()
    const hints = { env: {}, loadedModules: [] as const }
    expect(() => system32Path('where.exe/../cmd.exe', hints)).toThrow(/refusing system tool name/)
    expect(() => system32Path('C:\\Windows\\System32\\cmd.exe', hints)).toThrow(/refusing system tool name/)
    expect(() => system32Path('cmd\0.exe', hints)).toThrow(/refusing system tool name/)
    expect(() => system32Path('cmd.exe ', hints)).toThrow(/refusing system tool name/)
    expect(() => system32Path('cmd.exe.', hints)).toThrow(/refusing system tool name/)
  })
})

describe('what a person sets does not reach the check of the company policy', () => {
  const planted = {
    ProgramData: 'D:\\planted',
    ALLUSERSPROFILE: 'D:\\planted',
    PATH: 'D:\\planted',
    COMPLUS_Version: 'v0'
  }

  it('programDataPath is on the drive Windows runs from', () => {
    expect(programDataPath({ env: planted })).toBe('C:\\ProgramData')
    expect(programDataPath({ env: planted, loadedModules: ['D:\\Windows\\System32\\ntdll.dll'] })).toBe(
      'D:\\ProgramData'
    )
    expect(programDataPath({ env: { SystemRoot: '\\\\server\\share', SystemDrive: 'Z:' } })).toBe('C:\\ProgramData')
  })

  it('systemToolEnv names the validated Windows folder and the folders of the account, and nothing else', () => {
    const loadedModules = ['D:\\Windows\\System32\\ntdll.dll']
    expect(systemToolEnv({ env: planted, osHomedir: 'D:\\Users\\ana', loadedModules })).toEqual({
      SystemRoot: 'D:\\Windows',
      windir: 'D:\\Windows',
      SystemDrive: 'D:',
      PATH: 'D:\\Windows\\System32;D:\\Windows',
      USERPROFILE: 'D:\\Users\\ana',
      HOMEDRIVE: 'D:',
      HOMEPATH: '\\Users\\ana',
      TEMP: 'D:\\Users\\ana\\AppData\\Local\\Temp',
      TMP: 'D:\\Users\\ana\\AppData\\Local\\Temp',
      USERNAME: '',
      USERDOMAIN: '',
      LOGONSERVER: ''
    })
  })
})

describe('resolveComSpec', () => {
  const env = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', SystemDrive: 'C:' }

  it('falls back when ComSpec is outside System32 and keeps the validated cmd.exe', () => {
    pinWin32()
    const hints = { env, loadedModules: [] as readonly string[] }
    expect(resolveComSpec({ ...hints, env: { ...env, ComSpec: 'C:\\Temp\\cmd.exe' } })).toBe(`${PIN}\\cmd.exe`)
    expect(resolveComSpec({ ...hints, env: { ...env, ComSpec: 'C:\\Windows\\System32\\cmd.exe' } })).toBe(
      `${PIN}\\cmd.exe`
    )
    expect(resolveComSpec(hints)).toBe(`${PIN}\\cmd.exe`)
  })

  it('does not spawn a ComSpec spelling that only normalizes toward System32', () => {
    pinWin32()
    const odd = 'C:\\Windows\\System32\\..\\System32\\cmd.exe'
    expect(resolveComSpec({ env: { ...env, ComSpec: odd }, loadedModules: [] })).toBe(`${PIN}\\cmd.exe`)
    expect(resolveComSpec({ env: { ...env, ComSpec: 'C:\\Windows\\System32\\cmd.exe ' }, loadedModules: [] })).toBe(
      `${PIN}\\cmd.exe`
    )
    expect(resolveComSpec({ env: { ...env, COMSPEC: 'C:\\Temp\\cmd.exe' }, loadedModules: [] })).toBe(`${PIN}\\cmd.exe`)
    const oddCase = 'C:\\WINDOWS\\system32\\cmd.exe'
    const forward = 'C:/Windows/System32/cmd.exe'
    expect(resolveComSpec({ env: { ...env, ComSpec: oddCase }, loadedModules: [] })).toBe(`${PIN}\\cmd.exe`)
    expect(resolveComSpec({ env: { ...env, ComSpec: forward }, loadedModules: [] })).toBe(`${PIN}\\cmd.exe`)
    expect(resolveComSpec({ env: { ...env, ComSpec: forward }, loadedModules: [] })).not.toBe(forward)
  })

  it('on a D:\\Windows install, a foreign ComSpec still uses that install', () => {
    pinWin32()
    const dEnv = {
      SystemRoot: 'D:\\Windows',
      windir: 'D:\\Windows',
      SystemDrive: 'D:',
      ComSpec: 'C:\\Temp\\cmd.exe'
    }
    expect(resolveComSpec({ env: dEnv, loadedModules: ['D:\\Windows\\System32\\ntdll.dll'] })).toBe(
      'D:\\Windows\\System32\\cmd.exe'
    )
    expect(
      resolveComSpec({
        env: { ...dEnv, ComSpec: 'D:\\Windows\\System32\\cmd.exe' },
        loadedModules: ['D:\\Windows\\System32\\ntdll.dll']
      })
    ).toBe('D:\\Windows\\System32\\cmd.exe')
  })
})

describe('resolveLoginShell', () => {
  it('rejects SHELL outside the shells fixture and keeps a listed non-writable shell', async () => {
    expect(await resolveLoginShell({ SHELL: '/tmp/evil' }, QUIET_SHELLS)).toBe(LOGIN_SHELL_FALLBACK)
    expect(LOGIN_SHELL_FALLBACK).toBe('/bin/zsh')
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, QUIET_SHELLS)).toBe('/bin/bash')
  })

  it('rejects a listed shell that is group-writable, world-writable, missing, or not a file', async () => {
    const shells = async (): Promise<string> => '/bin/bash\n'
    const io = (mode: number | undefined, isFile = true): LoginShellIo => ({
      readShells: shells,
      stat: async (target) => {
        if (target === '/etc') return { mode: 0o040755, isFile: false }
        if (target === LOGIN_SHELLS_FILE) return { mode: 0o100644, isFile: true }
        if (target === '/bin') return { mode: 0o040755, isFile: false }
        if (target === '/bin/bash' && mode !== undefined) return { mode, isFile }
        return undefined
      }
    })
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, io(0o100775))).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, io(0o100666))).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, io(undefined))).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, io(0o100755, false))).toBe(LOGIN_SHELL_FALLBACK)
  })

  it('rejects a listed shell whose parent directory is group- or world-writable', async () => {
    const io: LoginShellIo = {
      readShells: async () => '/tmp/custom\n',
      stat: async (target) => {
        if (target === '/etc') return { mode: 0o040755, isFile: false }
        if (target === LOGIN_SHELLS_FILE) return { mode: 0o100644, isFile: true }
        if (target === '/tmp') return { mode: 0o041777, isFile: false }
        if (target === '/tmp/custom') return { mode: 0o100755, isFile: true }
        return undefined
      }
    }
    expect(await resolveLoginShell({ SHELL: '/tmp/custom' }, io)).toBe(LOGIN_SHELL_FALLBACK)
  })

  it('ignores a shells list whose parent directory is group- or world-writable', async () => {
    const io: LoginShellIo = {
      readShells: async () => '/bin/bash\n',
      stat: async (target) => {
        if (target === '/etc') return { mode: 0o040777, isFile: false }
        if (target === LOGIN_SHELLS_FILE) return { mode: 0o100644, isFile: true }
        if (target === '/bin') return { mode: 0o040755, isFile: false }
        if (target === '/bin/bash') return { mode: 0o100755, isFile: true }
        return undefined
      }
    }
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, io)).toBe(LOGIN_SHELL_FALLBACK)
  })

  it('ignores a shells list whose own file is group- or world-writable', async () => {
    const io: LoginShellIo = {
      readShells: async () => '/bin/bash\n',
      stat: async (target) => {
        if (target === '/etc') return { mode: 0o040755, isFile: false }
        if (target === LOGIN_SHELLS_FILE) return { mode: 0o100666, isFile: true }
        if (target === '/bin') return { mode: 0o040755, isFile: false }
        if (target === '/bin/bash') return { mode: 0o100755, isFile: true }
        return undefined
      }
    }
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, io)).toBe(LOGIN_SHELL_FALLBACK)
  })

  it('rejects an empty, relative, or traversing SHELL even when the text is listed', async () => {
    const io: LoginShellIo = {
      readShells: async () => '/tmp/evil/../../bin/bash\nbash\n',
      stat: async (target) => {
        if (target === '/etc') return { mode: 0o040755, isFile: false }
        if (target === LOGIN_SHELLS_FILE) return { mode: 0o100644, isFile: true }
        if (target === '/tmp/evil/../../bin/bash' || target === 'bash') return { mode: 0o100755, isFile: true }
        return { mode: 0o040755, isFile: false }
      }
    }
    expect(await resolveLoginShell({ SHELL: '/tmp/evil/../../bin/bash' }, io)).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: 'bash' }, io)).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({}, io)).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: '' }, io)).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: '/bin/bash ' }, io)).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: '/bin/bash\0' }, io)).toBe(LOGIN_SHELL_FALLBACK)
    expect(await resolveLoginShell({ SHELL: '/bin/bash\n' }, io)).toBe(LOGIN_SHELL_FALLBACK)
  })

  it('ignores a shells list that cannot be stat-ed', async () => {
    const io: LoginShellIo = {
      readShells: async () => '/bin/bash\n',
      stat: async () => undefined
    }
    expect(await resolveLoginShell({ SHELL: '/bin/bash' }, io)).toBe(LOGIN_SHELL_FALLBACK)
  })

  it('reads the shells file once through the shared cache', async () => {
    clearLoginShellCacheForTests()
    const mockedRead = vi.mocked(readFile)
    const mockedStat = vi.mocked(stat)
    mockedRead.mockClear()
    mockedStat.mockClear()
    mockedStat.mockImplementation(async (target) => {
      if (target === '/etc') return { mode: 0o040755, isFile: () => false } as Awaited<ReturnType<typeof stat>>
      if (target === LOGIN_SHELLS_FILE)
        return { mode: 0o100644, isFile: () => true } as Awaited<ReturnType<typeof stat>>
      return undefined as unknown as Awaited<ReturnType<typeof stat>>
    })
    mockedRead.mockImplementation(async (target) => {
      if (target === LOGIN_SHELLS_FILE) return '/bin/bash\n/bin/zsh\n'
      return ''
    })
    try {
      await resolveLoginShell({ SHELL: '/tmp/evil' })
      await resolveLoginShell({ SHELL: '/tmp/evil' })
      const reads = mockedRead.mock.calls.filter((call) => call[0] === LOGIN_SHELLS_FILE)
      expect(reads).toHaveLength(1)
    } finally {
      mockedStat.mockReset()
      mockedRead.mockReset()
    }
  })
})

describe('cachedRead', () => {
  it('calls the loader once and turns a failure into an empty string', async () => {
    const cache: { current?: Promise<string> } = {}
    let reads = 0
    const read = (): Promise<string> => {
      reads += 1
      return Promise.resolve('/bin/bash\n')
    }
    expect(await cachedRead(cache, read)).toBe('/bin/bash\n')
    expect(await cachedRead(cache, read)).toBe('/bin/bash\n')
    expect(reads).toBe(1)
    const failed: { current?: Promise<string> } = {}
    expect(await cachedRead(failed, () => Promise.reject(new Error('denied')))).toBe('')
    expect(await cachedRead(failed, () => Promise.reject(new Error('denied')))).toBe('')
  })
})
