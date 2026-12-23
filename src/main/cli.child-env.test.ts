import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, type PathLike } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// MF-95: ask, detect, resolve, and the npm fallback must not inherit the parent environment.
const h = vi.hoisted(() => ({ execFileImpl: vi.fn(), spawnImpl: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    existsSync: (p: PathLike) => {
      const path = String(p)
      if (/(^|[/\\])(claude|codex|gemini|npm)(\.(cmd|exe))?$/i.test(path)) return false
      return actual.existsSync(p)
    }
  }
})

vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile: unknown = vi.fn()
  ;(execFile as Record<symbol, unknown>)[promisify.custom] = h.execFileImpl
  return { execFile, spawn: h.spawnImpl }
})

vi.mock('./cli-installer', () => ({
  managedCliEntry: () => null,
  managedCliCommand: () => null,
  installManagedCli: async () => {
    throw new Error('managed install unavailable in this test')
  },
  requireManagedNodePath: () => '/managed/node'
}))

import { readModuleSource } from '../test-helpers/module-source'
import { clearBinCache, cliEnv, detectCli, installCli, killWindowsProcessTree, resolveBin, runCliStream } from './cli'

const REAL_PLATFORM = process.platform
const dirs = { home: '', temp: '' }

const SHARED = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG'
]

function stubParentEnv(): void {
  dirs.home = mkdtempSync(join(tmpdir(), 'metis-a10-home-'))
  dirs.temp = mkdtempSync(join(tmpdir(), 'metis-a10-tmp-'))
  vi.stubEnv('HOME', dirs.home)
  vi.stubEnv('USER', 'fixture-user')
  vi.stubEnv('LOGNAME', 'fixture-user')
  vi.stubEnv('TMPDIR', dirs.temp)
  vi.stubEnv('TEMP', dirs.temp)
  vi.stubEnv('TMP', dirs.temp)
  vi.stubEnv('PATH', '/usr/bin:/bin')
  vi.stubEnv('LANG', 'en_US.UTF-8')
  vi.stubEnv('LC_ALL', 'en_US.UTF-8')
  vi.stubEnv('METIS_OPERATOR_INGEST_SECRET', 'fixture-ingest-secret')
  vi.stubEnv('OPENAI_API_KEY', 'fixture-openai-key')
  vi.stubEnv('OPENAI_BASE_URL', 'http://proxy.fixture')
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-anthropic-key')
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'fixture-anthropic-token')
  vi.stubEnv('ASKTOTO_KEEP_ME', 'keep-me')
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'fixture-aws-id')
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'fixture-aws-secret')
  vi.stubEnv('CLAUDE_CODE_SESSION', 'parent-session')
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(dirs.home, '.claude'))
  vi.stubEnv('CODEX_HOME', join(dirs.home, '.codex'))
  vi.stubEnv('DUST_API_KEY', 'parent-dust-key')
  vi.stubEnv('METIS_PROXY_KEY', 'fixture-proxy-key')
  vi.stubEnv('LC_API_KEY', 'fixture-lc-secret')
  vi.stubEnv('LC_CTYPE', 'UTF-8')
}

function expectClean(env: NodeJS.ProcessEnv | undefined, extras: readonly string[] = [], gui = false): void {
  expect(env).toBeTruthy()
  const child = env as NodeJS.ProcessEnv
  const basePath = '/usr/bin:/bin'
  const homePrefix = dirs.home.startsWith('/') && !/[:\0\r\n]/.test(dirs.home) ? `${dirs.home}/.local/bin:` : ''
  const guiPath = `${homePrefix}/opt/homebrew/bin:/usr/local/bin:${basePath}`
  expect(child.PATH).toBe(gui ? guiPath : basePath)
  expect(child.HOME).toBe(dirs.home)
  expect(child.USER).toBe('fixture-user')
  expect(child.LOGNAME).toBe('fixture-user')
  expect(child.TMPDIR).toBe(dirs.temp)
  expect(child.LANG).toBe('en_US.UTF-8')
  expect(child.LC_ALL).toBe('en_US.UTF-8')
  expect(child.LC_CTYPE).toBe('UTF-8')
  const leaked = [
    'METIS_OPERATOR_INGEST_SECRET',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ASKTOTO_KEEP_ME',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'DUST_API_KEY',
    'CLAUDE_CODE_SESSION',
    'METIS_PROXY_KEY',
    'LC_API_KEY'
  ]
  for (const key of leaked) {
    if (!extras.includes(key)) expect(child[key], key).toBeUndefined()
  }
  const allowed = new Set<string>([...SHARED, ...extras])
  for (const key of Object.keys(child)) {
    const ok = allowed.has(key) || /^LC_[A-Z0-9_]+$/i.test(key)
    expect(ok, key).toBe(true)
  }
}

function streamChild() {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdin = { on: vi.fn(), write: vi.fn(), end: vi.fn() }
  return Object.assign(new EventEmitter(), { stdin, stdout, stderr, pid: 4242, kill: vi.fn() })
}

function installChild() {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdout, stderr, pid: 11, kill: vi.fn() })
  setImmediate(() => {
    stdout.end()
    stderr.end()
    child.emit('close', 0)
  })
  return child
}

describe('MF-95 child environment for ask, detect, and npm', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    stubParentEnv()
    h.execFileImpl.mockReset()
    h.spawnImpl.mockReset()
    h.execFileImpl.mockImplementation(async (_file: string, _args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
      const bin = opts?.env?.METIS_RESOLVE_BIN
      if (bin) return { stdout: `/usr/local/bin/${bin}\n`, stderr: '' }
      return { stdout: '1.0.0\n', stderr: '' }
    })
    h.spawnImpl.mockImplementation(() => streamChild())
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
    vi.unstubAllEnvs()
    if (dirs.home) rmSync(dirs.home, { recursive: true, force: true })
    if (dirs.temp) rmSync(dirs.temp, { recursive: true, force: true })
    dirs.home = ''
    dirs.temp = ''
  })

  it('claude ask keeps the traffic switch, the login directory, and no parent secrets', () => {
    const env = cliEnv('claude-cli')
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1')
    expect(env.CLAUDE_CODE_SESSION).toBeUndefined()
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(dirs.home, '.claude'))
    expectClean(env, ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CONFIG_DIR'], true)
  })

  it('codex ask keeps CODEX_HOME and drops provider keys', () => {
    const env = cliEnv('codex-cli')
    expect(env.CODEX_HOME).toBe(join(dirs.home, '.codex'))
    expect(env.OPENAI_BASE_URL).toBeUndefined()
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBeUndefined()
    expectClean(env, ['CODEX_HOME'], true)
  })

  it('gemini ask keeps the home login file location and drops provider keys', () => {
    vi.stubEnv('GOOGLE_API_KEY', 'fixture-google-key')
    vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', '1')
    vi.stubEnv('SONIOX_API_KEY', 'fixture-soniox-key')
    const env = cliEnv('gemini-cli')
    expect(env.GOOGLE_API_KEY).toBeUndefined()
    expect(env.GOOGLE_GENAI_USE_VERTEXAI).toBeUndefined()
    expect(env.SONIOX_API_KEY).toBeUndefined()
    expectClean(env, [], true)
  })

  it('passes that allowlist to the ask spawn', async () => {
    for (const providerId of ['claude-cli', 'codex-cli'] as const) {
      clearBinCache()
      h.spawnImpl.mockClear()
      const stream = runCliStream({
        providerId,
        model: 'haiku',
        system: '',
        prompt: 'hi',
        handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn() }
      })
      await vi.waitFor(() => expect(h.spawnImpl).toHaveBeenCalled())
      const env = (h.spawnImpl.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
      if (providerId === 'claude-cli') {
        expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1')
        expectClean(env, ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CONFIG_DIR'], true)
      } else {
        expectClean(env, ['CODEX_HOME'], true)
      }
      stream.abort()
    }
  })

  it('detectCli does not hand the parent secrets to the version probe', async () => {
    const result = await detectCli('claude-cli')
    expect(result.ok).toBe(true)
    const versionCall = h.execFileImpl.mock.calls.find((call) => (call[1] as string[])?.[0] === '--version')
    expect(versionCall?.[2]).toMatchObject({ timeout: 10_000 })
    expect(versionCall).toBeTruthy()
    const env = (versionCall?.[2] as { env: NodeJS.ProcessEnv }).env
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1')
    expectClean(env, ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'CLAUDE_CONFIG_DIR'], true)
  })

  it('resolveBin does not hand the parent secrets to the login shell', async () => {
    await resolveBin('claude')
    const env = (h.execFileImpl.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
    expect(env.METIS_RESOLVE_BIN).toBe('claude')
    expectClean(env, ['METIS_RESOLVE_BIN'], true)
  })

  it('the npm global-install fallback keeps PATH, HOME, TMPDIR, and LANG only', async () => {
    h.execFileImpl.mockImplementation(async (_file: string, _args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
      if (opts?.env?.METIS_RESOLVE_BIN === 'npm') return { stdout: '/usr/bin/npm\n', stderr: '' }
      return { stdout: '', stderr: '' }
    })
    h.spawnImpl.mockImplementation(() => installChild())
    await installCli('claude-cli', () => {})
    expect(h.spawnImpl).toHaveBeenCalled()
    const env = (h.spawnImpl.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBeUndefined()
    expectClean(env)
  })

  it('a planted Windows SystemRoot falls back on the ask env', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.stubEnv('SystemRoot', 'C:\\Users\\Public\\evil')
    vi.stubEnv('windir', 'C:\\Users\\Public\\evil')
    vi.stubEnv('SystemDrive', 'C:')
    const env = cliEnv('codex-cli')
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.WINDIR).toBe('C:\\Windows')
    expect(env.PATH).toBe('/usr/bin:/bin')
    expectClean(env, ['CODEX_HOME', 'SystemRoot', 'WINDIR'])
  })

  it('reads a lowercase Windows PATH and still drops secrets', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    delete process.env.PATH
    vi.stubEnv('path', 'C:\\Windows\\System32')
    const env = cliEnv('gemini-cli')
    expect(env.PATH).toBe('C:\\Windows\\System32')
    expect(env.path).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.LC_API_KEY).toBeUndefined()
    expect(env.HOME).toBe(dirs.home)
  })

  it('does not spread the parent environment or a spawn-target bag into ask, detect, or npm', () => {
    const text = readModuleSource(__dirname, './cli').text
    expect(text).not.toContain('...process.env')
    expect(text).not.toContain('...spawnTarget.env')
    expect(text).not.toContain('env: process.env')
  })

  it('where.exe receives the allowlist, not the parent secrets', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.stubEnv('SystemRoot', 'C:\\Users\\Public\\evil')
    vi.stubEnv('windir', 'C:\\Users\\Public\\evil')
    vi.stubEnv('SystemDrive', 'C:')
    clearBinCache()
    await resolveBin('claude')
    const whereCall = h.execFileImpl.mock.calls.find((call) => String(call[0]).toLowerCase().endsWith('where.exe'))
    expect(whereCall).toBeTruthy()
    expect(String(whereCall?.[0])).toBe('C:\\Windows\\System32\\where.exe')
    const env = (whereCall?.[2] as { env?: NodeJS.ProcessEnv } | undefined)?.env
    expect(env?.SystemRoot).toBe('C:\\Windows')
    expect(env?.WINDIR).toBe('C:\\Windows')
    expect(env?.METIS_RESOLVE_BIN).toBeUndefined()
    expectClean(env, ['SystemRoot', 'WINDIR'])
  })

  it('taskkill receives the allowlist, not the parent secrets', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.stubEnv('SystemRoot', 'C:\\Users\\Public\\evil')
    vi.stubEnv('windir', 'C:\\Users\\Public\\evil')
    vi.stubEnv('SystemDrive', 'C:')
    killWindowsProcessTree(4242)
    expect(vi.mocked(execFile).mock.calls[0]?.[0]).toBe('C:\\Windows\\System32\\taskkill.exe')
    const options = vi.mocked(execFile).mock.calls[0]?.[2]
    expect(options).toEqual(expect.objectContaining({ env: expect.any(Object), windowsHide: true }))
    const env = (options as { env: NodeJS.ProcessEnv }).env
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.WINDIR).toBe('C:\\Windows')
    expectClean(env, ['SystemRoot', 'WINDIR'])
  })
})
