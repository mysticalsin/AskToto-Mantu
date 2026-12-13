import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatTokenPreview,
  LOCAL_MCP_TOOLS,
  LocalMcpServer,
  verifyBearerToken,
  type LocalMcpProviders
} from './mcp-server'

function createProviders(): LocalMcpProviders {
  return {
    search_meetings: vi.fn(({ query, limit }) => [{ id: 'm1', title: `Match ${query}`, limit }]),
    get_meeting: vi.fn(({ id }) => ({ id, summary: 'Q4 review' })),
    list_dictations: vi.fn(({ limit }) => [{ id: 'd1', text: 'Hello world', limit }]),
    list_memos: vi.fn(({ limit }) => [{ id: 'vm1', text: 'Follow up with Sarah', limit }]),
    get_daily_digest: vi.fn(({ date }) => ({ date: date ?? '2026-12-08', items: 3 })),
    search_brain: vi.fn(({ query, limit }) => [{ entity: 'Acme', query, limit }]),
    get_person_brief: vi.fn(({ name }) => ({ name, role: 'VP Sales' })),
    list_commitments: vi.fn(({ status, limit }) => [{ id: 'c1', status: status ?? 'open', limit }])
  }
}

describe('LocalMcpServer', () => {
  const servers: LocalMcpServer[] = []

  afterEach(async () => {
    for (const s of servers) await s.stop()
    servers.length = 0
  })

  it('verifies bearer tokens in constant time and masks token previews', () => {
    const token = 'a'.repeat(64)
    expect(verifyBearerToken(`Bearer ${token}`, token)).toBe(true)
    expect(verifyBearerToken(`bearer ${token}`, token)).toBe(true)
    expect(verifyBearerToken(`Bearer ${'b'.repeat(64)}`, token)).toBe(false)
    expect(verifyBearerToken('Basic abc', token)).toBe(false)
    expect(verifyBearerToken(undefined, token)).toBe(false)
    expect(formatTokenPreview('1234567890abcdef')).toBe('1234...cdef')
    expect(formatTokenPreview('short')).toBe('****')
  })

  it('binds loopback-only and rejects unauthenticated or wrong-token requests', async () => {
    const srv = new LocalMcpServer({ port: 0, providers: createProviders() })
    servers.push(srv)
    const { url, port } = await srv.start()
    expect(url).toBe(`http://127.0.0.1:${port}/mcp`)
    expect(srv.getToken()).toHaveLength(64)

    const noAuth = await srv.inject({ method: 'POST', path: '/mcp', body: '{}' })
    expect(noAuth.status).toBe(401)

    const badAuth = await srv.inject({
      method: 'POST',
      path: '/mcp',
      headers: { Authorization: 'Bearer wrong-token' },
      body: '{}'
    })
    expect(badAuth.status).toBe(401)
  })

  it('serves MCP initialize, tools/list, and tools/call for all 8 read-only providers', async () => {
    const providers = createProviders()
    const srv = new LocalMcpServer({ port: 0, providers })
    servers.push(srv)
    await srv.start()
    const headers = {
      Authorization: `Bearer ${srv.getToken()}`,
      'Content-Type': 'application/json'
    }

    const initRes = await srv.inject({
      method: 'POST',
      path: '/mcp',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    })
    expect(initRes.status).toBe(200)
    expect(initRes.json<{ result: { serverInfo: { name: string } } }>().result.serverInfo.name).toBe('metis-local-mcp')

    const listRes = await srv.inject({
      method: 'POST',
      path: '/mcp',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    })
    const listJson = listRes.json<{ result: { tools: Array<{ name: string }> } }>()
    expect(listJson.result.tools.map((t) => t.name)).toEqual(LOCAL_MCP_TOOLS.map((t) => t.name))
    expect(listJson.result.tools).toHaveLength(8)

    const calls: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: 'search_meetings', args: { query: 'roadmap', limit: 5 } },
      { name: 'get_meeting', args: { id: 'm1' } },
      { name: 'list_dictations', args: { limit: 10 } },
      { name: 'list_memos', args: { limit: 4 } },
      { name: 'get_daily_digest', args: { date: '2026-12-08' } },
      { name: 'search_brain', args: { query: 'Acme', limit: 3 } },
      { name: 'get_person_brief', args: { name: 'Alex' } },
      { name: 'list_commitments', args: { status: 'open', limit: 8 } }
    ]

    for (const [idx, call] of calls.entries()) {
      const res = await srv.inject({
        method: 'POST',
        path: '/mcp',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 10 + idx,
          method: 'tools/call',
          params: { name: call.name, arguments: call.args }
        })
      })
      const body = res.json<{ result: { isError: boolean; content: Array<{ text: string }> } }>()
      expect(body.result.isError).toBe(false)
      expect(JSON.parse(body.result.content[0].text)).toBeTruthy()
    }

    const unknownRes = await srv.inject({
      method: 'POST',
      path: '/mcp',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'delete_everything', arguments: {} }
      })
    })
    expect(unknownRes.json<{ error: { code: number } }>().error.code).toBe(-32602)
  })

  it('serves authenticated REST read endpoints and stops cleanly', async () => {
    const srv = new LocalMcpServer({ port: 0, providers: createProviders() })
    servers.push(srv)
    await srv.start()
    const headers = { Authorization: `Bearer ${srv.getToken()}` }

    const health = await srv.inject({ method: 'GET', path: '/api/health', headers })
    expect(health.status).toBe(200)
    expect(health.json()).toEqual({ ok: true, server: 'metis-local-mcp' })

    const meetings = await srv.inject({ method: 'GET', path: '/api/meetings?q=budget&limit=2', headers })
    expect(meetings.json()).toEqual({ data: [{ id: 'm1', title: 'Match budget', limit: 2 }] })

    const person = await srv.inject({ method: 'GET', path: '/api/people/Alex%20Mercer', headers })
    expect(person.json()).toEqual({ data: { name: 'Alex Mercer', role: 'VP Sales' } })

    await srv.stop()
    expect(srv.isRunning()).toBe(false)
    expect(srv.getToken()).toBe('')
    expect(srv.getPort()).toBe(0)
  })

  it('clamps JSON-RPC tools/call limit through parseLimit and returns 400 on malformed percent-encoding', async () => {
    const providers = createProviders()
    const srv = new LocalMcpServer({ port: 0, providers })
    servers.push(srv)
    await srv.start()
    const headers = {
      Authorization: `Bearer ${srv.getToken()}`,
      'Content-Type': 'application/json'
    }

    await srv.inject({
      method: 'POST',
      path: '/mcp',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 50,
        method: 'tools/call',
        params: { name: 'list_dictations', arguments: { limit: 999999 } }
      })
    })
    expect(providers.list_dictations).toHaveBeenCalledWith({ limit: undefined })

    const badPath = await srv.inject({ method: 'GET', path: '/api/people/%E0%A4%A', headers })
    expect(badPath.status).toBe(400)
  })
})
