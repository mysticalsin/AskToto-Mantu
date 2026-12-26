import { describe, expect, it, vi } from 'vitest'

const dnsPin = vi.hoisted(() => ({ calls: 0 }))

vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...actual,
    lookup: async (_hostname: string, options?: { all?: boolean }) => {
      dnsPin.calls += 1
      const row = { address: '203.0.113.10', family: 4 }
      return (options?.all ? [row] : row) as never
    }
  }
})

import type { McpConnection } from '@shared/mcp-connections'
import { readOdooCoach } from '../connectors'
import { readSavedBrainConnection } from './read-live'

const TOKEN = ['fixture', 'odoo', 'key', '9f3a'].join('-')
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

describe('readSavedBrainConnection for Odoo', () => {
  it('reads a partner through JSON-RPC and keeps a token out of the error', async () => {
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(String(input).endsWith('/jsonrpc')).toBe(true)
      const body = bodyOf(init)
      if (body.params.service === 'common' && body.params.method === 'authenticate') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      }
      const model = body.params.args[3]
      expect(body.params.service).toBe('object')
      expect(body.params.method).toBe('execute_kw')
      expect(body.params.args[1]).toBe(7)
      if (model === 'res.partner') {
        return jsonResponse({ jsonrpc: '2.0', id: 2, result: [{ id: 1, name: 'Northwind' }] })
      }
      return jsonResponse({ jsonrpc: '2.0', id: 3, result: [] })
    })

    const texts = await readSavedBrainConnection(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    expect(texts.join('\n')).toContain('Northwind')
    const calls = fetchImpl.mock.calls.map((call) => bodyOf(call[1]))
    expect(calls.some((body) => body.params.service === 'common')).toBe(true)
    expect(calls.some((body) => body.params.args[3] === 'res.partner')).toBe(true)
    expect(calls.some((body) => body.params.args[3] === 'crm.lead')).toBe(true)
    expect(calls.some((body) => body.params.service === 'mcp')).toBe(false)

    const leaked = vi.fn(async (_input: Parameters<typeof fetch>[0]) =>
      jsonResponse({ error: { message: `bad ${TOKEN}`, data: TOKEN } })
    )
    const failed = await readOdooCoach(CONN, 'Northwind', { fetch: leaked, apiKey: TOKEN })
    expect(failed.ok).toBe(false)
    if (!failed.ok) {
      expect(failed.error).not.toContain(TOKEN)
      expect(JSON.stringify(failed)).not.toContain(TOKEN)
    }
  })

  it('keeps partner names when the deal read returns an error and drops the key', async () => {
    const logs: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(String(input).endsWith('/jsonrpc')).toBe(true)
      const body = bodyOf(init)
      if (body.params.service === 'common') return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      if (body.params.args[3] === 'res.partner') {
        return jsonResponse({ jsonrpc: '2.0', id: 2, result: [{ id: 1, name: 'Northwind' }] })
      }
      return jsonResponse({ jsonrpc: '2.0', id: 3, error: { message: `bad ${TOKEN}` } })
    })

    const texts = await readSavedBrainConnection(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    const full = await readOdooCoach(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    const models = fetchImpl.mock.calls
      .map((call) => bodyOf(call[1]).params.args[3])
      .filter((model) => typeof model === 'string')
    expect(models).toEqual(['res.partner', 'crm.lead', 'res.partner', 'crm.lead'])
    expect(texts.join('\n')).toContain('Northwind')
    expect(JSON.stringify(texts)).not.toContain(TOKEN)
    expect(JSON.stringify(full)).toContain('Northwind')
    expect(JSON.stringify(full)).not.toContain(TOKEN)
    expect(logs.join('\n')).not.toContain(TOKEN)
    spy.mockRestore()
  })
})
