import { describe, expect, it } from 'vitest'
import {
  ODOO_RESPONSE_MAX_CHARS,
  odooAuthenticate,
  odooJsonRpc,
  type OdooAuthenticateDeps
} from './odoo-jsonrpc'

const SECRET = 'super-secret-odoo-key'
const INPUT = {
  baseUrl: 'https://mycompany.example.com',
  database: 'mycompany',
  login: 'demo',
  credential: SECRET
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
    for (const blank of [{ baseUrl: '' }, { database: ' ' }, { login: '' }] as const) {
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
    expect(seenUrl).not.toContain(SECRET)
    expect(JSON.parse(String(seenInit?.body))).toEqual({
      jsonrpc: '2.0',
      method: 'call',
      id: 1,
      params: {
        service: 'common',
        method: 'authenticate',
        args: [INPUT.database, INPUT.login, SECRET, {}]
      }
    })
    expect(JSON.stringify(seenInit?.body)).not.toContain('res.users')
    expect(JSON.stringify(seenInit?.body)).not.toContain('execute')
  })

  it('trims the server URL and strips a query and hash before posting', async () => {
    let seenUrl = ''
    const fetchImpl = (async (url) => {
      seenUrl = String(url)
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: 7 })
    }) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(
      { ...INPUT, baseUrl: '  https://mycompany.example.com/odoo?x=1#frag  ' },
      { fetch: fetchImpl }
    )
    expect(result).toEqual({ ok: true, uid: 7 })
    expect(seenUrl).toBe('https://mycompany.example.com/odoo/jsonrpc')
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
    const fetchImpl = (async () =>
      jsonResponse({ jsonrpc: '2.0', id: 1, result: false })) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('rejected')
      expect(result).not.toHaveProperty('uid')
    }
  })

  it('does not treat a JSON-RPC error or a non-numeric result as success', async () => {
    const errorFetch = (async () =>
      jsonResponse({
        jsonrpc: '2.0',
        id: 1,
        error: { code: 200, message: `Odoo Server Error ${SECRET}` }
      })) as OdooAuthenticateDeps['fetch']
    const errorResult = await odooAuthenticate(INPUT, { fetch: errorFetch })
    expect(errorResult.ok).toBe(false)
    if (!errorResult.ok) {
      expect(errorResult.error.code).toBe('rpc-error')
      expect(JSON.stringify(errorResult)).not.toContain(SECRET)
    }

    for (const resultValue of ['7', 0, -3, 1.5, true, null]) {
      const fetchImpl = (async () =>
        jsonResponse({ jsonrpc: '2.0', id: 1, result: resultValue })) as OdooAuthenticateDeps['fetch']
      const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('rejected')
    }
  })

  it('does not accept a uid from a non-success HTTP status, even when the body contains one', async () => {
    const fetchImpl = (async () =>
      jsonResponse({ jsonrpc: '2.0', id: 1, result: 7, leak: SECRET }, 401)) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('bad-status')
      expect(result.error.message).toBe('The server responded with status 401.')
      expect(JSON.stringify(result)).not.toContain(SECRET)
    }
  })

  it('does not follow a redirect or repeat the location', async () => {
    const fetchImpl = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: `https://evil.example/${SECRET}` }
      })) as OdooAuthenticateDeps['fetch']
    const result = await odooAuthenticate(INPUT, { fetch: fetchImpl })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('redirect')
      expect(JSON.stringify(result)).not.toContain(SECRET)
      expect(JSON.stringify(result)).not.toContain('evil.example')
    }
  })

  it('does not call fetch for a non-https server URL, a Windows path, or embedded userinfo', async () => {
    const fetchImpl = (async () => {
      throw new Error('fetch must not be called')
    }) as OdooAuthenticateDeps['fetch']
    for (const baseUrl of [
      'http://mycompany.example.com',
      'C:\\odoo\\server',
      `https://user:${SECRET}@mycompany.example.com`,
      'file:///tmp/odoo'
    ]) {
      const result = await odooAuthenticate({ ...INPUT, baseUrl }, { fetch: fetchImpl })
      expect(result.ok, baseUrl).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('bad-url')
    }
  })

  it('maps a thrown network error to a closed message and aborts a hanging request', async () => {
    const network = (async () => {
      throw new Error(`ECONNREFUSED ${SECRET}`)
    }) as OdooAuthenticateDeps['fetch']
    const networkResult = await odooAuthenticate(INPUT, { fetch: network })
    expect(networkResult).toEqual({
      ok: false,
      error: { code: 'network', message: 'Network error reaching the server.' }
    })

    let aborted = false
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })) as OdooAuthenticateDeps['fetch']
    const timed = await odooAuthenticate(INPUT, { fetch: hanging, timeoutMs: 20 })
    expect(aborted).toBe(true)
    expect(timed).toEqual({ ok: false, error: { code: 'timeout', message: 'Timed out after 10 seconds.' } })
  })

  it('rejects an empty body, a non-object body, and a response larger than the cap', async () => {
    const empty = (async () => new Response('', { status: 200 })) as OdooAuthenticateDeps['fetch']
    const emptyResult = await odooAuthenticate(INPUT, { fetch: empty })
    expect(emptyResult.ok).toBe(false)
    if (!emptyResult.ok) expect(emptyResult.error.code).toBe('bad-body')

    const arrayBody = (async () => jsonResponse([7])) as OdooAuthenticateDeps['fetch']
    const arrayResult = await odooAuthenticate(INPUT, { fetch: arrayBody })
    expect(arrayResult.ok).toBe(false)
    if (!arrayResult.ok) expect(arrayResult.error.code).toBe('bad-body')

    const huge = (async () =>
      new Response('x'.repeat(ODOO_RESPONSE_MAX_CHARS + 1), { status: 200 })) as OdooAuthenticateDeps['fetch']
    const hugeResult = await odooJsonRpc(
      INPUT.baseUrl,
      { service: 'common', method: 'version', args: [] },
      { fetch: huge }
    )
    expect(hugeResult.ok).toBe(false)
    if (!hugeResult.ok) {
      expect(hugeResult.error.code).toBe('too-large')
      expect(hugeResult.error.message).not.toContain('x'.repeat(20))
    }
  })
})

describe('odooJsonRpc', () => {
  it('posts a version read with no credential in the body or the URL', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const fetchImpl = (async (url, init) => {
      seenUrl = String(url)
      seenInit = init
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: { server_version: '18.0' } })
    }) as OdooAuthenticateDeps['fetch']
    const result = await odooJsonRpc(
      INPUT.baseUrl,
      { service: 'common', method: 'version', args: [] },
      { fetch: fetchImpl }
    )
    expect(result).toEqual({ ok: true, result: { server_version: '18.0' } })
    expect(seenUrl).toBe('https://mycompany.example.com/jsonrpc')
    expect(seenUrl).not.toContain(SECRET)
    expect(String(seenInit?.body)).not.toContain(SECRET)
    expect(seenInit?.redirect).toBe('manual')
  })

  it('stops reading a response once it passes the size cap', async () => {
    let enqueued = 0
    const stream = new ReadableStream({
      pull(controller) {
        if (enqueued >= 300_000) {
          controller.close()
          return
        }
        const chunk = new Uint8Array(25_000)
        enqueued += chunk.byteLength
        controller.enqueue(chunk)
      }
    })
    const fetchImpl = (async () => new Response(stream, { status: 200 })) as OdooAuthenticateDeps['fetch']
    const result = await odooJsonRpc(
      INPUT.baseUrl,
      { service: 'common', method: 'version', args: [] },
      { fetch: fetchImpl }
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('too-large')
    expect(enqueued).toBeLessThanOrEqual(ODOO_RESPONSE_MAX_CHARS + 50_000)
  })
})
