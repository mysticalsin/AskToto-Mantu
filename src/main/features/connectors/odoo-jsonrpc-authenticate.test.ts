import { describe, expect, it } from 'vitest'
import { odooAuthenticate, type OdooAuthenticateDeps } from './odoo-jsonrpc-authenticate'

const INPUT = {
  baseUrl: 'https://mycompany.example.com',
  database: 'mycompany',
  login: 'demo',
  credential: 'api-key-placeholder'
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('odooAuthenticate', () => {
  it('fails closed with missing-credentials and does not call the server when the credential is blank', async () => {
    const fetchImpl = (async () => {
      throw new Error('fetch must not be called')
    }) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate({ ...INPUT, credential: '   ' }, { fetch: fetchImpl })
    expect(result).toEqual({
      ok: false,
      error: { code: 'missing-credentials', message: 'Odoo server URL, database, login, and credential are required.' }
    })
  })

  it('fails closed with missing-credentials when the url, database, or login is blank', async () => {
    const fetchImpl = (async () => {
      throw new Error('fetch must not be called')
    }) as OdooAuthenticateDeps['fetch']
    for (const blank of [
      { baseUrl: '' },
      { database: ' ' },
      { login: '' }
    ] as const) {
      const result = await odooAuthenticate({ ...INPUT, ...blank }, { fetch: fetchImpl })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('missing-credentials')
    }
  })

  it('posts common.authenticate and returns the numeric uid from the response', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const fetchImpl = (async (url, init) => {
      seenUrl = String(url)
      seenInit = init
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
    }) as OdooAuthenticateDeps['fetch']

    const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })

    expect(result).toEqual({ ok: true, uid: 7 })
    expect(seenUrl).toBe('https://mycompany.example.com/jsonrpc')
    expect(seenInit?.method).toBe('POST')
    expect(seenInit?.redirect).toBe('manual')
    const headers = seenInit?.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/json')
    expect(headers.authorization).toBeUndefined()
    expect(seenUrl).not.toContain(INPUT.credential)
    expect(JSON.parse(String(seenInit?.body))).toEqual({
      jsonrpc: '2.0',
      method: 'call',
      id: 1,
      params: {
        service: 'common',
        method: 'authenticate',
        args: [INPUT.database, INPUT.login, INPUT.credential, {}]
      }
    })
    expect(JSON.stringify(seenInit?.body)).not.toContain('res.users')
    expect(JSON.stringify(seenInit?.body)).not.toContain('execute')
  })

  it('keeps a single /jsonrpc path when the server URL already ends with it', async () => {
    let seenUrl = ''
    const fetchImpl = (async (url) => {
      seenUrl = String(url)
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
    }) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(
      { ...INPUT, baseUrl: 'https://mycompany.example.com/jsonrpc' },
      { fetch: fetchImpl }
    )
    expect(result).toEqual({ ok: true, uid: 7 })
    expect(seenUrl).toBe('https://mycompany.example.com/jsonrpc')
  })

  it('treats a false authenticate result as a rejection and does not invent a uid', async () => {
    const fetchImpl = (async () => jsonResponse({ jsonrpc: '2.0', id: 1, result: false })) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('rejected')
      expect(result).not.toHaveProperty('uid')
    }
  })

  it('does not treat a JSON-RPC error or a non-numeric result as success', async () => {
    const errorFetch = (async () =>
      jsonResponse({ jsonrpc: '2.0', id: 1, error: { code: 200, message: 'Odoo Server Error' } })) as OdooAuthenticateDeps['fetch']
    const errorResult = await odooAuthenticate(INPUT, { fetch: errorFetch })
    expect(errorResult.ok).toBe(false)
    if (!errorResult.ok) expect(errorResult.error.code).toBe('rpc-error')

    const stringUid = (async () => jsonResponse({ jsonrpc: '2.0', id: 1, result: '7' })) as OdooAuthenticateDeps['fetch']
    const stringResult = await odooAuthenticate(INPUT, { fetch: stringUid })
    expect(stringResult.ok).toBe(false)
    if (!stringResult.ok) expect(stringResult.error.code).toBe('rejected')
  })

  it('does not accept a uid from a non-success HTTP status', async () => {
    const fetchImpl = (async () => jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 }, 401)) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('bad-status')
  })

  it('does not follow a redirect', async () => {
    const fetchImpl = (async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/jsonrpc' } })) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('redirect')
  })

  it('does not call fetch for a non-https server URL', async () => {
    const fetchImpl = (async () => {
      throw new Error('fetch must not be called')
    }) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate({ ...INPUT, baseUrl: 'http://mycompany.example.com' }, { fetch: fetchImpl })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('bad-url')
  })
})
