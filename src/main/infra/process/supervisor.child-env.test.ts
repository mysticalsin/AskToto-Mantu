import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// MF-95: the sidecar supervisor must not forward the parent environment to the child.
const spawnMock = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: spawnMock.spawn }))

import { spawnSidecarProcess } from './supervisor'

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
}

function expectClean(env: NodeJS.ProcessEnv | undefined, extras: readonly string[] = []): void {
  expect(env).toBeTruthy()
  const child = env as NodeJS.ProcessEnv
  expect(child.PATH).toBe('/usr/bin:/bin')
  expect(child.HOME).toBe(dirs.home)
  expect(child.TMPDIR).toBe(dirs.temp)
  expect(child.LANG).toBe('en_US.UTF-8')
  expect(child.LC_ALL).toBe('en_US.UTF-8')
  for (const key of ['METIS_OPERATOR_INGEST_SECRET', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ASKTOTO_KEEP_ME']) {
    expect(child[key], key).toBeUndefined()
  }
  const winKeys = process.platform === 'win32' ? ['SystemRoot', 'WINDIR'] : []
  const allowed = new Set<string>([...SHARED, ...winKeys, ...extras])
  for (const key of Object.keys(child)) {
    const ok = allowed.has(key) || /^LC_[A-Z0-9_]+$/i.test(key)
    expect(ok, key).toBe(true)
  }
}

describe('MF-95 supervisor child environment', () => {
  beforeEach(() => {
    stubParentEnv()
    spawnMock.spawn.mockReset()
    spawnMock.spawn.mockReturnValue({ pid: 1, killed: false, kill: () => true })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (dirs.home) rmSync(dirs.home, { recursive: true, force: true })
    if (dirs.temp) rmSync(dirs.temp, { recursive: true, force: true })
    dirs.home = ''
    dirs.temp = ''
  })

  it('strips a llama env that was copied from the parent and keeps LLAMA_API_KEY', () => {
    spawnSidecarProcess(
      'llama-server',
      '/bin/llama-server',
      ['--port', '0'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, LLAMA_API_KEY: 'fixture-llama-key' }
      },
      vi.fn(),
      { METIS_SUPERVISION: 'off' }
    )
    const env = (spawnMock.spawn.mock.calls[0][2] as { env?: NodeJS.ProcessEnv }).env
    expect(env?.LLAMA_API_KEY).toBe('fixture-llama-key')
    expectClean(env, ['LLAMA_API_KEY'])
  })

  it('does not let an omitted env inherit the parent (fm-serve and llama share this spawn)', () => {
    spawnSidecarProcess(
      'fm-serve',
      '/usr/bin/fm',
      ['serve'],
      { stdio: 'ignore' },
      vi.fn(),
      { METIS_SUPERVISION: 'off' }
    )
    const env = (spawnMock.spawn.mock.calls[0][2] as { env?: NodeJS.ProcessEnv }).env
    expectClean(env)
  })
})
