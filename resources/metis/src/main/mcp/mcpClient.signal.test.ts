/**
 * mcpClient.signal.test.ts — the external cancellation seam on withMcpClient (CAP-30 session core).
 * The SDK Client is stubbed so a stalled server can be modelled without wall-clock waits; the stub
 * deliberately ignores the abort signal, proving the abort rejects the caller itself.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({
  connect: vi.fn(async (_t?: unknown, _o?: unknown) => undefined),
  close: vi.fn(async () => undefined),
  getServerCapabilities: vi.fn(() => ({ tools: {} }))
}))
const dispatchers = vi.hoisted(() => [] as Array<{ destroy: ReturnType<typeof vi.fn> }>)

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    connect = sdk.connect
    close = sdk.close
    getServerCapabilities = sdk.getServerCapabilities
  }
}))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: class {
    constructor(_url: URL, _init?: unknown) {}
  }
}))
vi.mock('../net/install-proxy', () => ({
  UnpinnableProxyError: class extends Error {},
  routeDispatcher: () => {
    const d = { destroy: vi.fn(async () => undefined) }
    dispatchers.push(d)
    return d
  }
}))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, auditLog: vi.fn() }))

import { withMcpClient } from './mcpClient'

const URL_OK = 'https://mcp.example.test/mcp'
const stall = (): Promise<never> => new Promise<never>(() => undefined)

describe('withMcpClient external abort signal', () => {
  beforeEach(() => {
    dispatchers.length = 0
    sdk.connect.mockReset().mockResolvedValue(undefined)
    sdk.close.mockClear()
  })

  it('aborting a stalled request rejects within 100 ms and destroys the dispatcher', async () => {
    const ac = new AbortController()
    const started = Date.now()
    const pending = withMcpClient(URL_OK, {}, 30_000, () => stall(), { signal: ac.signal })
    const outcome = pending.then(
      () => 'resolved',
      (e: Error) => e.name
    )
    await new Promise((r) => setTimeout(r, 20))
    ac.abort()
    expect(await outcome).toBe('AbortError')
    expect(Date.now() - started).toBeLessThan(120)
    expect(dispatchers).toHaveLength(1)
    expect(dispatchers[0]!.destroy).toHaveBeenCalled()
  })

  it('aborting during connect rejects too', async () => {
    sdk.connect.mockImplementation(() => stall())
    const ac = new AbortController()
    const pending = withMcpClient(URL_OK, {}, 30_000, async () => 'never', { signal: ac.signal })
    setTimeout(() => ac.abort(), 10)
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(dispatchers[0]!.destroy).toHaveBeenCalled()
  })

  it('an already-aborted signal rejects without opening any session', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(withMcpClient(URL_OK, {}, 30_000, async () => 'x', { signal: ac.signal })).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(sdk.connect).not.toHaveBeenCalled()
  })

  it('without a signal the behaviour is unchanged', async () => {
    await expect(withMcpClient(URL_OK, {}, 30_000, async () => 'ok')).resolves.toBe('ok')
  })
})
