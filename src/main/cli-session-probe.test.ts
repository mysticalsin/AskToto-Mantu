import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ execFileImpl: vi.fn() }))
const binProbe = vi.hoisted(() => ({ hit: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: () => binProbe.hit }
})

vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile: unknown = vi.fn()
  ;(execFile as Record<symbol, unknown>)[promisify.custom] = h.execFileImpl
  return { execFile, spawn: vi.fn() }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))

vi.mock('./cli-installer', () => ({
  managedCliEntry: () => null,
  managedCliCommand: () => null,
  installManagedCli: async () => {
    throw new Error('managed install unavailable in this test')
  },
  requireManagedNodePath: () => '/managed/node'
}))

import { checkCliSession, clearBinCache } from './cli'

const REAL_PLATFORM = process.platform

describe('checkCliSession passes the login identity the fake CLI requires', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    clearBinCache()
    binProbe.hit = false
    vi.stubEnv('HOME', '/Users/example-owner')
    vi.stubEnv('USER', 'example-owner')
    vi.stubEnv('LOGNAME', 'example-owner')
    vi.stubEnv('TMPDIR', '/tmp/example')
    vi.stubEnv('PATH', '/usr/bin:/bin')
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-should-not-leak')
    h.execFileImpl.mockReset()
    h.execFileImpl.mockImplementation(
      async (_file: string, args: string[], opts?: { env?: NodeJS.ProcessEnv; shell?: boolean; timeout?: number }) => {
        expect(opts?.shell).not.toBe(true)
        if (args?.[0] === '-lc') return { stdout: '/tmp/fake-claude\n', stderr: '' }
        if (args?.[0] === 'auth') {
          const env = opts?.env ?? {}
          const loggedIn = Boolean(env.HOME && env.USER)
          const body = JSON.stringify({ loggedIn, email: 'person@example.test', orgId: 'org_should_not_log' })
          return { stdout: body, stderr: '' }
        }
        return { stdout: '', stderr: '' }
      }
    )
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
    vi.unstubAllEnvs()
    clearBinCache()
  })

  it('reports live when HOME and USER reach claude auth status, and never a billed turn', async () => {
    expect(await checkCliSession('claude-cli')).toBe('live')
    const probe = h.execFileImpl.mock.calls.find((call) => (call[1] as string[])?.[0] === 'auth')
    expect(probe?.[1]).toEqual(['auth', 'status'])
    const env = (probe?.[2] as { env: NodeJS.ProcessEnv; timeout?: number }).env
    expect(env.HOME).toBe('/Users/example-owner')
    expect(env.USER).toBe('example-owner')
    expect(env.LOGNAME).toBe('example-owner')
    expect(env.TMPDIR).toBe('/tmp/example')
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect((probe?.[2] as { timeout?: number }).timeout).toBeLessThanOrEqual(8_000)
    const allArgs = h.execFileImpl.mock.calls.flatMap((call) => (call[1] as string[]) ?? [])
    expect(allArgs).not.toContain('--disallowedTools')
    expect(allArgs).not.toContain('-p')
  })

  it('an empty USER is not a login, so the same fake CLI stays signed out', async () => {
    vi.stubEnv('USER', '')
    vi.stubEnv('LOGNAME', '')
    expect(await checkCliSession('claude-cli')).toBe('signed-out')
  })
})
