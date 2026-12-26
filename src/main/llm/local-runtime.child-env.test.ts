import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// MF-95: llama-server must not inherit the parent environment. The per-session key still travels in env.
const spawnSidecar = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/fixture-userdata' }
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: () => true }
})
vi.mock('../infra/process/supervisor', () => ({
  spawnSidecarProcess: (...args: unknown[]) => spawnSidecar(...args),
  stopSidecarProcess: vi.fn(),
  markSidecarProcessUsable: vi.fn()
}))

import { readModuleSource } from '../../test-helpers/module-source'
import { sessionKey, start, stop } from './local-runtime'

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
  vi.stubEnv('METIS_SUPERVISION', 'off')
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

describe('MF-95 llama-server child environment', () => {
  beforeEach(() => {
    stubParentEnv()
    spawnSidecar.mockReset()
    spawnSidecar.mockImplementation(() => {
      const stdout = new EventEmitter()
      const stderr = new EventEmitter()
      const proc = Object.assign(new EventEmitter(), {
        stdout,
        stderr,
        pid: 77,
        killed: false,
        kill: vi.fn(() => true)
      })
      setImmediate(() => stdout.emit('data', Buffer.from('listening on http://127.0.0.1:9\n')))
      return { child: proc, supervised: false }
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 200 })))
  })

  afterEach(() => {
    stop()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    if (dirs.home) rmSync(dirs.home, { recursive: true, force: true })
    if (dirs.temp) rmSync(dirs.temp, { recursive: true, force: true })
    dirs.home = ''
    dirs.temp = ''
  })

  it('passes PATH, HOME, TMPDIR, LANG, and the session key, never the parent secrets', async () => {
    await start(
      {
        gguf: '/models/fixture.gguf',
        mmproj: '/models/fixture.mmproj',
        ctxSize: 512,
        parallel: 1,
        gpuLayers: 0
      },
      'mac'
    )
    expect(spawnSidecar).toHaveBeenCalled()
    const env = (spawnSidecar.mock.calls[0][3] as { env: NodeJS.ProcessEnv }).env
    expect(env.LLAMA_API_KEY).toBe(sessionKey())
    expect(env.LLAMA_API_KEY).toMatch(/^[0-9a-f]{64}$/)
    expectClean(env, ['LLAMA_API_KEY'])
  })

  it('does not spread the parent environment into the llama spawn', () => {
    const text = readModuleSource(__dirname, './local-runtime').text
    expect(text).not.toContain('...process.env')
  })
})
