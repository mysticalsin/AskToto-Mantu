import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// MF-95: `dust status` must not inherit the parent environment.
const spawnMock = vi.hoisted(() => vi.fn())

vi.mock('node:child_process', () => ({ spawn: spawnMock, execFile: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))
vi.mock('./cli', () => ({
  resolveBin: vi.fn(async (bin: string) => (bin === 'dust' ? '/usr/local/bin/dust' : null)),
  resolveSpawnTarget: (bin: string, args: string[]) => ({
    command: bin,
    args,
    env: { OPENAI_API_KEY: 'smuggled-openai', ASKTOTO_KEEP_ME: 'smuggled', CI: '0' }
  }),
  killWindowsProcessTree: vi.fn()
}))
vi.mock('./dust-secret-store', () => ({
  DUST_KEYCHAIN_SERVICE: 'dust-cli',
  readDustSecret: vi.fn(async () => ({ value: null }))
}))

import { readModuleSource } from '../test-helpers/module-source'
import { refreshDustCliSession } from './dustcli'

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
  for (const key of [
    'METIS_OPERATOR_INGEST_SECRET',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'DUST_API_KEY',
    'ASKTOTO_KEEP_ME'
  ]) {
    if (!extras.includes(key)) expect(child[key], key).toBeUndefined()
  }
  const allowed = new Set<string>([...SHARED, ...extras])
  for (const key of Object.keys(child)) {
    const ok = allowed.has(key) || /^LC_[A-Z0-9_]+$/i.test(key)
    expect(ok, key).toBe(true)
  }
}

describe('MF-95 dust status child environment', () => {
  beforeEach(() => {
    stubParentEnv()
    spawnMock.mockReset()
    spawnMock.mockImplementation(() => {
      const child = new EventEmitter()
      setImmediate(() => child.emit('close', 0))
      return child
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (dirs.home) rmSync(dirs.home, { recursive: true, force: true })
    if (dirs.temp) rmSync(dirs.temp, { recursive: true, force: true })
    dirs.home = ''
    dirs.temp = ''
  })

  it('passes CI and the allowlist, never the parent secrets or a parent Dust key', async () => {
    await refreshDustCliSession()
    expect(spawnMock).toHaveBeenCalled()
    const env = (spawnMock.mock.calls[0][2] as { env: NodeJS.ProcessEnv }).env
    expect(env.CI).toBe('1')
    expectClean(env, ['CI'])
  })

  it('does not spread the parent environment into dust status', () => {
    const text = readModuleSource(__dirname, './dustcli').text
    expect(text).not.toContain('...process.env')
    expect(text).not.toContain('env: process.env')
  })
})
