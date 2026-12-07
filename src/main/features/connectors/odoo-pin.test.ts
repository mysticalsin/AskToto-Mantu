import { beforeEach, describe, expect, it, vi } from 'vitest'

const TOKEN = ['fixture', 'odoo', 'key', '9f3a'].join('-')
const DIAL = Symbol.for('metis.odoo.dialedAddress')
const dnsState = vi.hoisted(() => ({
  calls: 0,
  answers: [['203.0.113.10'], ['203.0.113.99']] as string[][]
}))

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

import type { McpConnection } from '@shared/mcp-connections'
import { readOdooCoach } from './index'

const CONN: McpConnection = {
  id: 'odoo',
  kind: 'odoo',
  label: 'Odoo',
  endpointUrl: 'https://odoo.example.test',
  connected: true,
  tools: [],
  extraHeaders: {},
  odooDatabase: 'acme',
  odooLogin: 'reader'
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function bodyOf(init: RequestInit | undefined): { params: { service: string; method: string; args: unknown[] } } {
  return JSON.parse(String(init?.body))
}

describe('Odoo JSON-RPC dials one pinned address', () => {
  const logs: string[] = []
  let spy: ReturnType<typeof vi.spyOn> | undefined

  beforeEach(() => {
    dnsState.calls = 0
    dnsState.answers = [['203.0.113.10'], ['203.0.113.99']]
    logs.length = 0
    spy?.mockRestore()
    spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
  })

  it('uses the first answer for every request and leaves the key out of errors and logs', async () => {
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input))
      expect(url.protocol).toBe('https:')
      expect(url.pathname.endsWith('/jsonrpc')).toBe(true)
      const body = bodyOf(init)
      if (body.params.service === 'common') return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      if (body.params.args[3] === 'res.partner') {
        return jsonResponse({ jsonrpc: '2.0', id: 2, result: [{ id: 1, name: 'Northwind' }] })
      }
      return jsonResponse({ jsonrpc: '2.0', id: 3, error: { message: `bad ${TOKEN}` } })
    })

    const result = await readOdooCoach(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    const dialed = fetchImpl.mock.calls.map((call) => {
      const init = call[1] as RequestInit & { [DIAL]?: string }
      return init[DIAL]
    })
    expect(dnsState.calls).toBe(1)
    expect(dialed).toEqual(['203.0.113.10', '203.0.113.10', '203.0.113.10'])
    expect(JSON.stringify(result)).toContain('Northwind')
    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(logs.join('\n')).not.toContain(TOKEN)
  })

  it('does not send the key when the pinned address is a metadata address', async () => {
    dnsState.answers = [['169.254.169.254']]
    const fetchImpl = vi.fn(async () => jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 }))
    const result = await readOdooCoach(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(logs.join('\n')).not.toContain(TOKEN)
  })
})
