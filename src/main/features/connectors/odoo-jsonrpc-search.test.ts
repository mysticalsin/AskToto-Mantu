import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, net: { fetch: globalThis.fetch } }))
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...actual,
    lookup: async () => [{ address: '203.0.113.10', family: 4 }] as never
  }
})

import { readOdooCoach } from './odoo-jsonrpc-search'

const TOKEN = ['fixture', 'odoo', 'key', '9f3a'].join('-')
const CONN = {
  endpointUrl: 'https://odoo.example.test',
  odooDatabase: 'mantu',
  odooLogin: 'tony@mantu.com'
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function bodyOf(init: RequestInit | undefined): {
  params: { service: string; method: string; args: unknown[] }
} {
  return JSON.parse(String(init?.body ?? '{}'))
}

function ilikeTerm(init: RequestInit | undefined): string | undefined {
  const domain = bodyOf(init).params.args[5] as Array<Array<[string, string, string]>> | undefined
  return domain?.[0]?.[0]?.[2]
}

describe('readOdooCoach (Odoo JSON-RPC search)', () => {
  it('does not call the server for a blank query', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch must not be called')
    })
    const result = await readOdooCoach(CONN, '   ', { fetch: fetchImpl, apiKey: TOKEN })
    expect(result).toEqual({ ok: true, texts: [] })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('fails closed without a saved key, database, or login', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch must not be called')
    })
    for (const conn of [
      { ...CONN, odooDatabase: ' ' },
      { ...CONN, odooLogin: '' },
      CONN
    ]) {
      const key = conn === CONN ? '  ' : TOKEN
      const result = await readOdooCoach(conn, 'Northwind', { fetch: fetchImpl, apiKey: key })
      expect(result).toEqual({ ok: false, error: 'Odoo needs a saved API key.' })
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects a non-https Odoo URL before authenticate', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('fetch must not be called')
    })
    const result = await readOdooCoach(
      { ...CONN, endpointUrl: 'http://odoo.example.test' },
      'Northwind',
      { fetch: fetchImpl, apiKey: TOKEN }
    )
    expect(result).toEqual({ ok: false, error: 'Only an https Odoo server URL can be used.' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('strips LIKE wildcards from the search term so % and _ cannot widen ilike', async () => {
    const seen: string[] = []
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = bodyOf(init)
      if (body.params.method === 'authenticate') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      }
      const term = ilikeTerm(init)
      if (term) seen.push(term)
      expect(body.params.args[4]).toBe('search_read')
      expect(body.params.args[6]).toEqual({ fields: ['name'], limit: 5 })
      return jsonResponse({ jsonrpc: '2.0', id: 2, result: [{ id: 1, name: 'Northwind' }] })
    })

    const result = await readOdooCoach(CONN, '  %North_wind\\  ', { fetch: fetchImpl, apiKey: TOKEN })
    expect(result).toEqual({ ok: true, texts: ['Northwind'] })
    expect(seen).toEqual(['North wind', 'North wind'])
    expect(seen.join(' ')).not.toMatch(/[%_\\]/)
  })

  it('caps the search term at 80 characters', async () => {
    let term = ''
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = bodyOf(init)
      if (body.params.method === 'authenticate') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      }
      term = ilikeTerm(init) ?? ''
      return jsonResponse({ jsonrpc: '2.0', id: 2, result: [] })
    })

    const result = await readOdooCoach(CONN, 'N'.repeat(120), { fetch: fetchImpl, apiKey: TOKEN })
    expect(result).toEqual({ ok: true, texts: [] })
    expect(term).toBe('N'.repeat(80))
  })

  it('drops partner names that contain the API key and never returns the key in errors', async () => {
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = bodyOf(init)
      if (body.params.method === 'authenticate') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      }
      if (body.params.args[3] === 'res.partner') {
        return jsonResponse({
          jsonrpc: '2.0',
          id: 2,
          result: [
            { id: 1, name: `Acme ${TOKEN}` },
            { id: 2, name: '  Northwind  ' },
            { id: 3, name: 12 }
          ]
        })
      }
      return jsonResponse({ jsonrpc: '2.0', id: 3, error: { message: `bad ${TOKEN}` } })
    })

    const result = await readOdooCoach(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    expect(result).toEqual({ ok: true, texts: ['Northwind'] })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it('deduplicates names across partner and lead models', async () => {
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = bodyOf(init)
      if (body.params.method === 'authenticate') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      }
      return jsonResponse({
        jsonrpc: '2.0',
        id: 2,
        result: [{ id: 1, name: 'Northwind' }]
      })
    })

    const result = await readOdooCoach(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    expect(result).toEqual({ ok: true, texts: ['Northwind'] })
  })

  it('does not follow redirects and keeps the key out of the error', async () => {
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = bodyOf(init)
      if (body.params.method === 'authenticate') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      }
      return new Response('', { status: 302, headers: { location: `https://evil.example/${TOKEN}` } })
    })

    const result = await readOdooCoach(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toBe('Redirects are not followed.')
      expect(result.error).not.toContain(TOKEN)
    }
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it('treats a non-JSON search body as a closed failure without leaking the key', async () => {
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = bodyOf(init)
      if (body.params.method === 'authenticate') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
      }
      return new Response(`not-json ${TOKEN}`, {
        status: 200,
        headers: { 'content-type': 'text/plain' }
      })
    })

    const result = await readOdooCoach(CONN, 'Northwind', { fetch: fetchImpl, apiKey: TOKEN })
    expect(result).toEqual({ ok: false, error: 'The server did not return JSON.' })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })
})
