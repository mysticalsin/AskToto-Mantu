/**
 * install-proxy.test.ts — MQA-190.
 *
 * `installProxyAwareFetch()` is the FIRST await inside `app.whenReady()` (src/main/index.ts), ahead of
 * `runStep('createTray')` / `runStep('createWindow')`. Its OS-proxy probe is
 * `session.defaultSession.resolveProxy(...)`, which on a machine configured with "use an automatic
 * configuration script" has to fetch and compile a PAC file first. Off the corporate network that host
 * can black-hole, and nothing in this module bounded the wait: no AbortSignal, no deadline. The user got
 * no tray icon, no window and no error for however long Chromium took to give up.
 *
 * These are behavioural, not source-level: a resolver that never settles must not stop boot, and a
 * resolver that settles LATE must still end with the proxy installed — otherwise the deadline would
 * trade a boot stall for a provider outage on exactly the networks this module exists to serve.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { LookupFunction } from 'node:net'

const resolveProxy = vi.fn<(url: string) => Promise<string>>()
const setGlobalDispatcher = vi.fn()

vi.mock('electron', () => ({
  session: { defaultSession: { resolveProxy: (url: string) => resolveProxy(url) } }
}))

vi.mock('../logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

const fakes = vi.hoisted(() => {
  class FakeProxyAgent {
    readonly uri: string
    constructor(opts: { uri: string; factory?: unknown }) {
      this.uri = opts.uri
    }
  }
  class FakeAgent {
    constructor(public readonly opts: unknown) {}
  }
  class FakeEnvHttpProxyAgent {
    constructor(public readonly opts?: unknown) {}
  }
  return { FakeProxyAgent, FakeAgent, FakeEnvHttpProxyAgent }
})
const { FakeProxyAgent, FakeAgent, FakeEnvHttpProxyAgent } = fakes

vi.mock('undici', () => ({
  Agent: fakes.FakeAgent,
  EnvHttpProxyAgent: fakes.FakeEnvHttpProxyAgent,
  ProxyAgent: fakes.FakeProxyAgent,
  setGlobalDispatcher: (d: unknown) => setGlobalDispatcher(d)
}))

const installTrust = vi.hoisted(() => vi.fn(() => ({ status: 'installed' })))
const installTrustOffThread = vi.hoisted(() => vi.fn(async () => ({ status: 'installed' })))
vi.mock('./system-ca', () => ({
  installSystemCaTrust: installTrust,
  installSystemCaTrustOffThread: installTrustOffThread,
  isSystemCaTrustSettled: () => false,
  systemCaTrustGeneration: () => 0
}))

import { installProxyAwareFetch, routeDispatcher } from './install-proxy'
import { mainLog } from '../logger'

const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']
const SOCKS_PROXY_URLS = ['socks5://127.0.0.1:1080', 'socks://127.0.0.1:1080'] as const
const SOCKS_PROXY_CASES = PROXY_ENV_KEYS.flatMap((proxyEnvKey) =>
  SOCKS_PROXY_URLS.map((proxyUrl) => [proxyEnvKey, proxyUrl] as const)
)

describe('MQA-190 — the OS proxy probe must never hold boot open', () => {
  let saved: Record<string, string | undefined>

  beforeEach(() => {
    vi.useFakeTimers()
    saved = {}
    for (const k of PROXY_ENV_KEYS) {
      saved[k] = process.env[k]
      delete process.env[k]
    }
    resolveProxy.mockReset()
    setGlobalDispatcher.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const k of PROXY_ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  it('resolves within the deadline when resolveProxy never settles, so the tray and window still get created', async () => {
    resolveProxy.mockReturnValue(new Promise<string>(() => {})) // a PAC host that black-holes

    let settled = false
    const boot = installProxyAwareFetch().then(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(5_000)
    await boot
    expect(settled).toBe(true)
    // Boot continues on a direct dispatcher rather than on nothing at all.
    expect(setGlobalDispatcher).toHaveBeenCalledTimes(1)
    expect(setGlobalDispatcher.mock.calls[0][0]).toBeInstanceOf(FakeAgent)
  })

  it('still installs the proxy when a slow PAC answers AFTER the deadline', async () => {
    // The regression the deadline could introduce: a corporate machine actually ON the corporate network,
    // whose PAC merely takes a few seconds, must not silently lose proxy routing for the whole session.
    let land: (v: string) => void = () => {}
    resolveProxy.mockReturnValue(
      new Promise<string>((r) => {
        land = r
      })
    )

    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(5_000)])
    expect(setGlobalDispatcher).toHaveBeenCalledTimes(1)

    land('PROXY corp-proxy.internal:8080')
    await vi.advanceTimersByTimeAsync(0)

    expect(setGlobalDispatcher).toHaveBeenCalledTimes(2)
    const late = setGlobalDispatcher.mock.calls[1][0] as InstanceType<typeof FakeProxyAgent>
    expect(late).toBeInstanceOf(FakeProxyAgent)
    expect(late.uri).toBe('http://corp-proxy.internal:8080')
  })

  it('installs the system proxy immediately when the resolver answers promptly', async () => {
    resolveProxy.mockResolvedValue('PROXY fast-proxy.corp:3128')
    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(0)])
    expect(setGlobalDispatcher).toHaveBeenCalledTimes(1)
    expect((setGlobalDispatcher.mock.calls[0][0] as InstanceType<typeof FakeProxyAgent>).uri).toBe(
      'http://fast-proxy.corp:3128'
    )
  })

  it('does not wait for a timer when resolveProxy is pending: installs direct right away and hot-swaps when it resolves', async () => {
    let land: (v: string) => void = () => {}
    resolveProxy.mockReturnValue(
      new Promise<string>((r) => {
        land = r
      })
    )

    // Resolves on microtasks alone with zero timer advance so createWindow() is never blocked.
    await installProxyAwareFetch()
    expect(setGlobalDispatcher).toHaveBeenCalledTimes(1)
    expect(setGlobalDispatcher.mock.calls[0][0]).toBeInstanceOf(FakeAgent)

    land('PROXY bg-proxy.corp:8080')
    await Promise.resolve()
    await Promise.resolve()

    expect(setGlobalDispatcher).toHaveBeenCalledTimes(2)
    const swapped = setGlobalDispatcher.mock.calls[1][0] as InstanceType<typeof FakeProxyAgent>
    expect(swapped).toBeInstanceOf(FakeProxyAgent)
    expect(swapped.uri).toBe('http://bg-proxy.corp:8080')
  })
})

describe('D9-13 — a SOCKS-only OS proxy is reported, not called "no proxy configured"', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    for (const k of PROXY_ENV_KEYS) delete process.env[k]
    resolveProxy.mockReset()
    setGlobalDispatcher.mockReset()
    vi.mocked(mainLog.info).mockClear()
    vi.mocked(mainLog.warn).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const logged = (fn: typeof mainLog.info): string => vi.mocked(fn).mock.calls.flat().join('\n')

  it('goes direct, warns that SOCKS cannot be used, and points at HTTPS_PROXY', async () => {
    resolveProxy.mockResolvedValue('SOCKS5 corp-socks.internal:1080')
    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(0)])
    expect(setGlobalDispatcher.mock.calls[0][0]).toBeInstanceOf(FakeAgent)
    expect(logged(mainLog.warn)).toContain(
      "[net] system proxy is SOCKS-only, which Métis can't use; set HTTPS_PROXY to an HTTP proxy."
    )
    expect(logged(mainLog.info)).not.toContain('no proxy configured')
  })

  it('still says no proxy configured when the OS answers DIRECT', async () => {
    resolveProxy.mockResolvedValue('DIRECT')
    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(0)])
    expect(logged(mainLog.info)).toContain('no proxy configured')
    expect(logged(mainLog.warn)).not.toContain('SOCKS')
  })

  it('warns for a SOCKS-only answer that lands after the boot deadline too', async () => {
    let land: (v: string) => void = () => {}
    resolveProxy.mockReturnValue(new Promise<string>((r) => void (land = r)))
    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(5_000)])
    land('SOCKS5 corp-socks.internal:1080')
    await vi.advanceTimersByTimeAsync(0)
    expect(logged(mainLog.warn)).toContain('SOCKS-only')
  })
})

/**
 * M2-0147 needs a second dispatcher that routes exactly like the global one, but with its own
 * connect-time `lookup` — so mcpClient.ts can pin one MCP session's resolved address without bypassing
 * whatever proxy this machine is behind (env, system/PAC, or none). `routeDispatcher(lookup)` is that
 * function: same route, a fresh dispatcher, parameterized by `lookup`.
 */
describe('routeDispatcher — a second dispatcher that routes like the global one', () => {
  const lookup = vi.fn() as unknown as LookupFunction

  beforeEach(() => {
    vi.useFakeTimers()
    for (const k of PROXY_ENV_KEYS) delete process.env[k]
    resolveProxy.mockReset()
    setGlobalDispatcher.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
    for (const k of PROXY_ENV_KEYS) delete process.env[k]
  })

  it('P1: DIRECT route — a FakeAgent whose opts.connect.lookup is the given lookup', async () => {
    resolveProxy.mockResolvedValue('DIRECT')
    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(0)])

    const d = routeDispatcher(lookup) as unknown as InstanceType<typeof FakeAgent>
    expect(d).toBeInstanceOf(FakeAgent)
    expect(d.opts).toMatchObject({ connect: { lookup } })
  })

  it('P2: env proxy (HTTPS_PROXY set) — a FakeEnvHttpProxyAgent whose opts.connect.lookup is the given lookup', async () => {
    process.env.HTTPS_PROXY = 'http://env-proxy.corp:8080'
    await installProxyAwareFetch()

    const d = routeDispatcher(lookup) as unknown as InstanceType<typeof FakeEnvHttpProxyAgent>
    expect(d).toBeInstanceOf(FakeEnvHttpProxyAgent)
    expect(d.opts).toMatchObject({ connect: { lookup } })
  })

  it('P3: system proxy answered promptly — a FakeProxyAgent carrying the proxy uri', async () => {
    resolveProxy.mockResolvedValue('PROXY system-proxy.corp:3128')
    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(0)])

    const d = routeDispatcher(lookup) as unknown as InstanceType<typeof FakeProxyAgent>
    expect(d).toBeInstanceOf(FakeProxyAgent)
    expect(d.uri).toBe('http://system-proxy.corp:3128')
  })

  it('P4: a PAC that lands after the boot deadline — routeDispatcher follows the late upgrade to the proxy', async () => {
    let land: (v: string) => void = () => {}
    resolveProxy.mockReturnValue(
      new Promise<string>((r) => {
        land = r
      })
    )
    await Promise.all([installProxyAwareFetch(), vi.advanceTimersByTimeAsync(5_000)])
    expect(routeDispatcher(lookup)).toBeInstanceOf(FakeAgent) // still direct — the PAC hasn't landed yet

    land('PROXY late-proxy.corp:8080')
    await vi.advanceTimersByTimeAsync(0)

    const d = routeDispatcher(lookup) as unknown as InstanceType<typeof FakeProxyAgent>
    expect(d).toBeInstanceOf(FakeProxyAgent)
    expect(d.uri).toBe('http://late-proxy.corp:8080')
  })

  // M2-0222 — a SOCKS proxy is sent the host name by undici, outside any hook a pinned session could use
  // to hold it to the address `lookup` resolved, so a pinned dispatcher must refuse it outright rather than
  // silently resolving through it unpinned. Boot itself is unaffected: the SHARED global dispatcher (no
  // `lookup`) still installs normally.
  it.each(
    SOCKS_PROXY_CASES
  )('P5: %s %s proxy — boot still installs the global dispatcher, but a pinned session is refused', async (proxyEnvKey, proxyUrl) => {
    process.env[proxyEnvKey] = proxyUrl
    await installProxyAwareFetch()

    expect(setGlobalDispatcher).toHaveBeenCalledTimes(1)
    expect(setGlobalDispatcher.mock.calls[0][0]).toBeInstanceOf(FakeEnvHttpProxyAgent)
    expect(() => routeDispatcher(lookup)).toThrow(/SOCKS/)
  })

  it('P5: a later HTTP_PROXY SOCKS route is refused even when HTTPS_PROXY selected env boot mode', async () => {
    process.env.HTTPS_PROXY = 'http://env-proxy.corp:8080'
    process.env.HTTP_PROXY = 'socks5://127.0.0.1:1080'
    await installProxyAwareFetch()

    expect(setGlobalDispatcher).toHaveBeenCalledTimes(1)
    expect(setGlobalDispatcher.mock.calls[0][0]).toBeInstanceOf(FakeEnvHttpProxyAgent)
    expect(() => routeDispatcher(lookup)).toThrow(/SOCKS/)
  })

  // process.env keys are case-insensitive on Windows, so setting both names collapses to one variable.
  it.skipIf(process.platform === 'win32')(
    'P5: a lowercase https_proxy SOCKS route is refused even when HTTPS_PROXY selected env boot mode',
    async () => {
      process.env.HTTPS_PROXY = 'http://env-proxy.corp:8080'
      process.env.https_proxy = 'socks5://127.0.0.1:1080'
      await installProxyAwareFetch()

      expect(setGlobalDispatcher).toHaveBeenCalledTimes(1)
      expect(setGlobalDispatcher.mock.calls[0][0]).toBeInstanceOf(FakeEnvHttpProxyAgent)
      expect(() => routeDispatcher(lookup)).toThrow(/SOCKS/)
    }
  )
})

describe('CA-DEFER — the OS trust is off the boot path', () => {
  beforeEach(() => {
    resolveProxy.mockResolvedValue('DIRECT')
    installTrust.mockClear()
    installTrustOffThread.mockClear()
  })

  // 2.22.0 Windows package (merge 74a19565) measured streamFirstTextMs 3239 then 4445 against
  // max 3000; main 9e23a30a 2.21.3 on the same kind of runner at the same time was 268 then 250.
  // Pre-merge 2.22.0 heads (old src) were 247–252. The only shipped runtime difference vs main is
  // app.getVersion()/FileVersion 2.22.0, which on a hosted Windows runner makes later boot jobs
  // (toast shortcut, sidecar reaper, whisper) and the OS store read slow enough that a first typed
  // ask — Node fetch to the local TLS mock — waited for installSystemCaTrustOffThread. Starting the
  // roots thread only after first show, sixth in the bootWork queue, put that wait on Enter.
  it('starts the OS-roots thread immediately, even when later boot jobs never run', async () => {
    const jobs: Array<{ name: string; job: () => unknown }> = []
    await installProxyAwareFetch({ run: (name, job) => jobs.push({ name, job }) })
    expect(installTrustOffThread).toHaveBeenCalled()
    expect(installTrust).not.toHaveBeenCalled()
    expect(jobs.map((j) => j.name)).toEqual(['installSystemCaTrust'])
    // The queued job has not run: a 2.22.0 Windows first ask must not wait for it.
  })

  it('does not read the OS store on this thread (the second thread does)', async () => {
    await installProxyAwareFetch()
    expect(installTrustOffThread).toHaveBeenCalled()
    expect(installTrust).not.toHaveBeenCalled()
  })

  it('queues the install on the deferred boot work, and the job is idempotent with the start already in flight', async () => {
    const jobs: Array<{ name: string; job: () => unknown }> = []
    await installProxyAwareFetch({ run: (name, job) => jobs.push({ name, job }) })
    expect(installTrustOffThread).toHaveBeenCalledTimes(1)
    expect(jobs.map((j) => j.name)).toEqual(['installSystemCaTrust'])
    await jobs[0].job()
    expect(installTrustOffThread).toHaveBeenCalledTimes(2)
    expect(installTrust).not.toHaveBeenCalled()
  })
})

describe('2.22.0 Windows first ask — boot order', () => {
  it('index.ts starts proxy/CA install before the Windows toast and sidecar boot jobs', () => {
    const source = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8')
    const ca = source.indexOf('await installProxyAwareFetch(bootWork)')
    const toast = source.indexOf("bootWork.run('portableToastShortcut'")
    const reaper = source.indexOf("bootWork.run('runBootSidecarReaper'")
    expect(ca).toBeGreaterThan(-1)
    expect(toast).toBeGreaterThan(-1)
    expect(reaper).toBeGreaterThan(-1)
    expect(ca).toBeLessThan(toast)
    expect(ca).toBeLessThan(reaper)
  })
})
