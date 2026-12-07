import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, net: { fetch: globalThis.fetch } }))
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...actual,
    lookup: async () => [{ address: '203.0.113.10', family: 4 }] as never
  }
})

import { writeOdooMeeting } from './odoo-jsonrpc-write'

const CONN = {
  endpointUrl: 'https://odoo.example.test',
  odooDatabase: 'mantu',
  odooLogin: 'tony@mantu.com'
}

describe('writeOdooMeeting (Odoo JSON-RPC write)', () => {
  it('posts a meeting note onto a matching crm.lead via message_post', async () => {
    const calls: Array<{ method: string; model?: string }> = []
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      const args = body.params?.args ?? []
      if (body.params?.method === 'authenticate') {
        calls.push({ method: 'authenticate' })
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 42 }), { status: 200 })
      }
      const model = args[3]
      const method = args[4]
      calls.push({ model, method })
      if (method === 'search') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: [99] }), { status: 200 })
      }
      if (method === 'message_post') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: 777 }), { status: 200 })
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 })
    }

    const res = await writeOdooMeeting(
      CONN,
      'odoo_log_meeting_note',
      { title: 'Northwind Deal', date: '2026-12-07', summary: 'Agreed on Q1 rollout.' },
      { fetch: fetchImpl, apiKey: 'odoo-secret-key-999' }
    )
    expect(res).toEqual({ ok: true, result: { model: 'crm.lead', id: 99, action: 'message_post' } })
    expect(calls).toEqual([
      { method: 'authenticate' },
      { model: 'crm.lead', method: 'search' },
      { model: 'crm.lead', method: 'message_post' }
    ])
  })

  it('creates a new crm.lead when odoo_create_crm_lead is chosen or no existing lead matches', async () => {
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (body.params?.method === 'authenticate') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 7 }), { status: 200 })
      }
      if (body.params?.args?.[4] === 'create') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: 123 }), { status: 200 })
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: [] }), { status: 200 })
    }

    const res = await writeOdooMeeting(
      CONN,
      'odoo_create_crm_lead',
      { title: 'New Account Call', date: '2026-12-07', summary: 'Discovery recap.' },
      { fetch: fetchImpl, apiKey: 'odoo-secret-key-999' }
    )
    expect(res).toEqual({ ok: true, result: { model: 'crm.lead', id: 123, action: 'create' } })
  })
})
