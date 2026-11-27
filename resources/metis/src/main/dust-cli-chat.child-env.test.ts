import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// MF-95: managed Dust chat and the seeded-session cleanup must not inherit the parent environment.
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn()
}))
vi.mock('./managed-node', () => ({
  ensureManagedNode: vi.fn(async () => null),
  resolveManagedNode: vi.fn(),
  vcredistExePath: vi.fn(() => null),
  vcredistQuietArgs: vi.fn(() => ['/quiet', '/norestart'])
}))
vi.mock('./cli-installer', () => ({
  managedCliEntry: vi.fn(),
  installManagedCli: vi.fn()
}))

import { spawn } from 'node:child_process'
import { readModuleSource } from '../test-helpers/module-source'
import { clearSeededDustCliSession, ensureManagedDustCli, runManagedDustChat } from './dust-cli-chat'
import { managedCliEntry } from './cli-installer'
import { resolveManagedNode, vcredistExePath } from './managed-node'

const dirs = { home: '', temp: '', dust: '' }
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
  dirs.dust = mkdtempSync(join(tmpdir(), 'metis-a10-dust-'))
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
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-anthropic-key')
  vi.stubEnv('ASKTOTO_KEEP_ME', 'keep-me')
  vi.stubEnv('DUST_API_KEY', 'parent-dust-key')
  delete process.env.ASKTOTO_LOCAL_KEYSTORE
}

function expectClean(env: NodeJS.ProcessEnv | undefined, extras: readonly string[] = []): void {
  expect(env).toBeTruthy()
  const child = env as NodeJS.ProcessEnv
  expect(child.PATH).toBe('/usr/bin:/bin')
  expect(child.HOME).toBe(dirs.home)
  expect(child.USER).toBe('fixture-user')
  expect(child.LOGNAME).toBe('fixture-user')
  expect(child.TMPDIR).toBe(dirs.temp)
  expect(child.LANG).toBe('en_US.UTF-8')
  expect(child.LC_ALL).toBe('en_US.UTF-8')
  for (const key of ['METIS_OPERATOR_INGEST_SECRET', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ASKTOTO_KEEP_ME']) {
    expect(child[key], key).toBeUndefined()
  }
  const allowed = new Set<string>([...SHARED, ...extras])
  for (const key of Object.keys(child)) {
    const ok = allowed.has(key) || /^LC_[A-Z0-9_]+$/i.test(key)
    expect(ok, key).toBe(true)
  }
}

describe('MF-95 managed Dust child environment', () => {
  beforeEach(() => {
    stubParentEnv()
    vi.mocked(resolveManagedNode).mockReturnValue({
      node: join(dirs.dust, 'node'),
      npm: join(dirs.dust, 'npm'),
      source: 'packaged'
    })
    vi.mocked(managedCliEntry).mockReturnValue({ entry: join(dirs.dust, 'index.js'), version: '0.4.5' })
    vi.mocked(spawn).mockReset()
    vi.mocked(spawn).mockImplementation(() => {
      const child = new EventEmitter()
      setImmediate(() => child.emit('close', 0))
      return child as never
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const dir of [dirs.home, dirs.temp, dirs.dust]) {
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
    dirs.home = ''
    dirs.temp = ''
    dirs.dust = ''
  })

  it('chat and its keytar seed receive only the allowlist plus the explicit Dust token', async () => {
    await runManagedDustChat({
      message: 'Synthetic request',
      apiKey: 'explicit-dust-token',
      workspaceId: 'fixture-workspace'
    })
    expect(vi.mocked(spawn).mock.calls.length).toBeGreaterThanOrEqual(2)
    for (const call of vi.mocked(spawn).mock.calls) {
      const env = (call[2] as { env: NodeJS.ProcessEnv }).env
      expect(env.CI).toBe('1')
      expect(env.DUST_API_KEY).toBe('explicit-dust-token')
      expect(env.DUST_WORKSPACE_ID).toBe('fixture-workspace')
      expectClean(env, ['CI', 'DUST_API_KEY', 'DUST_WORKSPACE_ID'])
    }
  })

  it('the Visual C++ installer does not inherit the parent secrets', async () => {
    const previous = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    vi.mocked(vcredistExePath).mockReturnValue('C:\\Windows\\System32\\vc_redist.x64.exe')
    try {
      await ensureManagedDustCli()
      expect(spawn).toHaveBeenCalled()
      const env = (vi.mocked(spawn).mock.calls[0][2] as { env?: NodeJS.ProcessEnv }).env
      expectClean(env, ['SystemRoot', 'WINDIR'])
    } finally {
      Object.defineProperty(process, 'platform', { value: previous, configurable: true })
    }
  })

  it('does not spread the parent environment into a dust child', () => {
    const text = readModuleSource(__dirname, './dust-cli-chat').text
    expect(text).not.toContain('...process.env')
    expect(text).not.toContain('env: process.env')
  })

  it('session cleanup does not inherit the parent secrets', async () => {
    await clearSeededDustCliSession('explicit-dust-token')
    expect(spawn).toHaveBeenCalled()
    const env = (vi.mocked(spawn).mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
    expect(env.CI).toBe('1')
    expect(env.DUST_API_KEY).toBe('explicit-dust-token')
    expect(env.DUST_WORKSPACE_ID).toBeUndefined()
    expectClean(env, ['CI', 'DUST_API_KEY'])
  })
})
