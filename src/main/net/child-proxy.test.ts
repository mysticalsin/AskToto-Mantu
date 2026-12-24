import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Programs the app starts must leave the machine the same way the app does: through the proxy the
// operating system names for the host each one contacts.

const resolveProxy = vi.fn<(url: string) => Promise<string>>()

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/fixture', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() },
  session: { defaultSession: { resolveProxy: (url: string) => resolveProxy(url) } }
}))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, auditLog: vi.fn() }))
// The proxy watch starts once the OS trust is in place; the real one waits for a thread the fake clock cannot hurry.
vi.mock('./system-ca', () => ({
  installSystemCaTrust: () => ({ status: 'installed' }),
  installSystemCaTrustOffThread: async () => ({ status: 'installed' }),
  isSystemCaTrustSettled: () => true,
  systemCaTrustGeneration: () => 1
}))

const PROXY_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
]

const byHost = (answers: Record<string, string>) => async (url: string) => answers[new URL(url).host] ?? 'DIRECT'

const start = async () => {
  const { installProxyAwareFetch } = await import('./install-proxy')
  await installProxyAwareFetch({ run: (_name, job) => void job() })
  await vi.advanceTimersByTimeAsync(0)
  return await import('../cli')
}

describe('proxy settings of started programs', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    resolveProxy.mockReset()
    for (const key of PROXY_KEYS) vi.stubEnv(key, '')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('gives each assistant the proxy named for the host it contacts', async () => {
    resolveProxy.mockImplementation(byHost({ 'api.anthropic.com': 'PROXY gate.example:3128' }))
    const { cliEnv } = await start()

    expect(cliEnv('claude-cli')).toMatchObject({ HTTPS_PROXY: 'http://gate.example:3128' })
    expect(cliEnv('claude-cli').NO_PROXY).toContain('localhost')
    expect(cliEnv('codex-cli').HTTPS_PROXY).toBeUndefined()
  })

  it('adds nothing on a machine without a proxy', async () => {
    resolveProxy.mockResolvedValue('DIRECT')
    const { cliEnv } = await start()

    expect(Object.keys(cliEnv('claude-cli')).filter((key) => /proxy/i.test(key))).toEqual([])
  })

  it("passes on the environment's own proxy and exclusions", async () => {
    vi.stubEnv('HTTPS_PROXY', 'http://env.example:8080')
    vi.stubEnv('NO_PROXY', '.internal.example')
    resolveProxy.mockResolvedValue('DIRECT')
    const { cliEnv } = await start()

    const env = cliEnv('codex-cli')
    expect(env.HTTPS_PROXY).toBe('http://env.example:8080')
    expect(env.NO_PROXY).toContain('.internal.example')
  })

  it('follows a proxy that changes while the app runs', async () => {
    resolveProxy.mockResolvedValue('PROXY office.example:3128')
    const { cliEnv } = await start()
    expect(cliEnv('claude-cli').HTTPS_PROXY).toBe('http://office.example:3128')

    resolveProxy.mockResolvedValue('DIRECT')
    await vi.advanceTimersByTimeAsync(60_000)

    expect(cliEnv('claude-cli').HTTPS_PROXY).toBeUndefined()
  })

  it('gives the package install the registry proxy', async () => {
    resolveProxy.mockImplementation(byHost({ 'registry.npmjs.org': 'PROXY gate.example:3128' }))
    await start()
    const { sanitizedSpawnEnv } = await import('../cli-installer')

    expect(sanitizedSpawnEnv({ PATH: '/usr/bin' })).toMatchObject({ HTTPS_PROXY: 'http://gate.example:3128' })
  })
})
