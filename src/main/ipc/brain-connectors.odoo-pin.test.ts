import { beforeEach, describe, expect, it, vi } from 'vitest'

const TOKEN = ['fixture', 'odoo', 'key', '9f3a'].join('-')
const DIAL = Symbol.for('metis.odoo.dialedAddress')
const dnsState = vi.hoisted(() => ({ calls: 0, answers: [['203.0.113.10'], ['203.0.113.99']] as string[][] }))

vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...actual,
    lookup: async (_hostname: string, options?: { all?: boolean }) => {
      const batch = dnsState.answers[Math.min(dnsState.calls, dnsState.answers.length - 1)] ?? []
      dnsState.calls += 1
      const rows = batch.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
      return (options?.all ? rows : rows[0]) as never
    }
  }
})

import { BRAIN_CONNECTOR_IPC } from '@shared/brain-connectors'
import type { McpConnection } from '@shared/mcp-connections'
import { registerBrainConnectorIpc } from './brain-connectors'

const payload = { baseUrl: 'https://odoo.example.test', database: 'acme', login: 'reader', apiKey: TOKEN }

function setup(fetchImpl: typeof fetch) {
  let rows: McpConnection[] = []
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>()
  registerBrainConnectorIpc({
    ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) } as never,
    assertMainWindow: () => undefined,
    requireAuth: () => true,
    getSettings: () => ({ mcpConnections: rows }),
    setSettings: (patch) => {
      rows = patch.mcpConnections
    },
    setMcpApiKey: () => undefined,
    connectMcp: vi.fn(async () => ({ ok: true })),
    auditLog: () => undefined,
    ownServersRule: async () => null,
    fetch: fetchImpl
  })
  return (): Promise<unknown> => handlers.get(BRAIN_CONNECTOR_IPC.odooConnect)!({}, payload)
}

describe('brain:odooConnect dials one pinned address', () => {
  beforeEach(() => {
    dnsState.calls = 0
    dnsState.answers = [['203.0.113.10'], ['203.0.113.99']]
  })

  it('looks the host up once, dials that address, sends the key in the body only', async () => {
    const seen: Array<{ body: string; dial: unknown }> = []
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      seen.push({ body: String(init?.body), dial: (init as Record<symbol, unknown>)[DIAL] })
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 7 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as unknown as typeof fetch
    const result = await setup(fetchImpl)()
    expect(dnsState.calls).toBe(1)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.dial).toBe('203.0.113.10')
    expect(seen[0]!.body).toContain(TOKEN)
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it('does not call fetch for a metadata address, and the result has no key', async () => {
    dnsState.answers = [['169.254.169.254']]
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const result = await setup(fetchImpl)()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })
})
