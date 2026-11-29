import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CONNECTOR_CATALOG, isWriteEffect } from '@shared/connector-catalog'
import { allowedClassesFor } from '@shared/connector-effects'
import { OUTLOOK_DRAFT_SCOPES, OUTLOOK_EVENT_SCOPES } from '../../outlook-write'
import { createBuiltinHandlers } from './connector-handlers'
import { OUTLOOK_CONSENT_COPY } from './connector-runtime'

const MAIN = join(__dirname, '..', '..')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : []
  })
}

describe('connector catalog <-> handler contract', () => {
  const handlers = createBuiltinHandlers()

  it('has a handler for every catalog op and a catalog entry for every handler (no advertised fake)', () => {
    expect(Object.keys(handlers).sort()).toEqual(CONNECTOR_CATALOG.map((op) => op.opId).sort())
  })

  it('declares the same scopes the Graph code actually requests', () => {
    const byId = (id: string) => CONNECTOR_CATALOG.find((op) => op.opId === id)?.scopes
    expect(byId('outlook.draft.create')).toEqual(OUTLOOK_DRAFT_SCOPES)
    expect(byId('outlook.event.create')).toEqual(OUTLOOK_EVENT_SCOPES)
  })

  it('carries consent copy for every write op so a stale grant keeps the existing honest message', () => {
    for (const op of CONNECTOR_CATALOG.filter((o) => o.kind === 'outlook' && isWriteEffect(o.effect))) {
      expect(OUTLOOK_CONSENT_COPY[op.opId]).toMatch(/will not send/i)
    }
  })

  it('has no Graph consent copy for Apple Calendar, whose permission is an OS permission', () => {
    expect(OUTLOOK_CONSENT_COPY['apple.calendar.event.create']).toBeUndefined()
  })

  it('declares an apple_calendar write op that the handler map really serves', () => {
    const op = CONNECTOR_CATALOG.find((o) => o.kind === 'apple_calendar')
    expect(op && isWriteEffect(op.effect)).toBe(true)
    expect(Object.keys(handlers)).toContain('apple.calendar.event.create')
  })

  it('fails Odoo authenticate when url, database, login, or password is missing', async () => {
    let called = false
    const odooHandlers = createBuiltinHandlers({
      fetch: (async () => {
        called = true
        return new Response('{}', { status: 200 })
      }) as typeof fetch
    })
    const run = odooHandlers['odoo.session.authenticate']
    const base = { baseUrl: 'https://odoo.example.com', db: 'prod', login: 'ada', password: 'secret' }
    for (const key of ['baseUrl', 'db', 'login', 'password'] as const) {
      const result = await run({ ...base, [key]: '' } as never, {} as never)
      expect(result.ok).toBe(false)
    }
    expect(called).toBe(false)
  })

  it('treats a mocked Odoo authenticate response with a uid as the only success path', async () => {
    let seenUrl = ''
    let seenBody = ''
    const odooHandlers = createBuiltinHandlers({
      fetch: (async (url, init) => {
        seenUrl = String(url)
        seenBody = String(init?.body ?? '')
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, result: { uid: 7 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }) as typeof fetch
    })
    const ok = await odooHandlers['odoo.session.authenticate'](
      { baseUrl: 'https://odoo.example.com/', db: 'prod', login: 'ada', password: 'secret' } as never,
      {} as never
    )
    expect(ok).toEqual({ ok: true, output: { uid: 7 } })
    expect(seenUrl).toBe('https://odoo.example.com/web/session/authenticate')
    expect(JSON.parse(seenBody)).toEqual({
      jsonrpc: '2.0',
      method: 'call',
      params: { db: 'prod', login: 'ada', password: 'secret' }
    })

    const noUid = createBuiltinHandlers({
      fetch: (async () =>
        new Response(JSON.stringify({ jsonrpc: '2.0', result: { username: 'ada' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })) as typeof fetch
    })
    const rejected = await noUid['odoo.session.authenticate'](
      { baseUrl: 'https://odoo.example.com', db: 'prod', login: 'ada', password: 'secret' } as never,
      {} as never
    )
    expect(rejected.ok).toBe(false)
  })

  it('fails GitHub MCP connect when the token is missing', async () => {
    let called = false
    const githubHandlers = createBuiltinHandlers({
      fetch: (async () => {
        called = true
        return new Response('{}', { status: 200 })
      }) as typeof fetch
    })
    const result = await githubHandlers['github.mcp.connect']({ token: '   ' } as never, {} as never)
    expect(result.ok).toBe(false)
    expect(called).toBe(false)
  })

  it('treats a mocked GitHub tools/list as the only success path', async () => {
    const githubHandlers = createBuiltinHandlers({
      fetch: (async (_url, init) => {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { method?: string }
        const headers = init?.headers as Record<string, string>
        expect(headers.authorization).toBe('Bearer ghp-secret')
        if (payload.method === 'initialize') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        if (payload.method === 'notifications/initialized') return new Response(null, { status: 202 })
        if (payload.method === 'tools/list') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'get_file_contents' }] } }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' }
            }
          )
        }
        return new Response('{}', { status: 500 })
      }) as typeof fetch
    })
    const ok = await githubHandlers['github.mcp.connect']({ token: 'ghp-secret' } as never, {} as never)
    expect(ok).toEqual({ ok: true, output: { tools: ['get_file_contents'] } })

    const noTools = createBuiltinHandlers({
      fetch: (async (_url, init) => {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { method?: string }
        if (payload.method === 'initialize') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        if (payload.method === 'tools/list') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { username: 'ada' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        return new Response(null, { status: 202 })
      }) as typeof fetch
    })
    const rejected = await noTools['github.mcp.connect']({ token: 'ghp-secret' } as never, {} as never)
    expect(rejected.ok).toBe(false)
  })

  it('fails Slack auth.test when the bot token is missing', async () => {
    let called = false
    const slackHandlers = createBuiltinHandlers({
      fetch: (async () => {
        called = true
        return new Response('{}', { status: 200 })
      }) as typeof fetch
    })
    const result = await slackHandlers['slack.auth.test']({ token: '   ' } as never, {} as never)
    expect(result.ok).toBe(false)
    expect(called).toBe(false)
  })

  it('treats a mocked Slack auth.test workspace as the only success path', async () => {
    let seenUrl = ''
    let seenAuth = ''
    const slackHandlers = createBuiltinHandlers({
      fetch: (async (url, init) => {
        seenUrl = String(url)
        seenAuth = ((init?.headers ?? {}) as Record<string, string>).authorization ?? ''
        return new Response(JSON.stringify({ ok: true, team: 'Acme', user: 'ada' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }) as typeof fetch
    })
    const ok = await slackHandlers['slack.auth.test']({ token: 'xoxb-secret' } as never, {} as never)
    expect(ok).toEqual({ ok: true, output: { team: 'Acme' } })
    expect(seenUrl).toBe('https://slack.com/api/auth.test')
    expect(seenAuth).toBe('Bearer xoxb-secret')

    const noWorkspace = createBuiltinHandlers({
      fetch: (async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })) as typeof fetch
    })
    const rejected = await noWorkspace['slack.auth.test']({ token: 'xoxb-secret' } as never, {} as never)
    expect(rejected.ok).toBe(false)
  })

  it('fails GitLab current-user when the URL or token is missing', async () => {
    let called = false
    const gitlabHandlers = createBuiltinHandlers({
      fetch: (async () => {
        called = true
        return new Response('{}', { status: 200 })
      }) as typeof fetch
    })
    const run = gitlabHandlers['gitlab.user.current']
    expect((await run({ baseUrl: '   ', token: 'glpat-secret' } as never, {} as never)).ok).toBe(false)
    expect((await run({ baseUrl: 'https://gitlab.com', token: '   ' } as never, {} as never)).ok).toBe(false)
    expect(called).toBe(false)
  })

  it('treats a mocked GitLab username as the only success path', async () => {
    let seenUrl = ''
    let seenToken = ''
    const gitlabHandlers = createBuiltinHandlers({
      fetch: (async (url, init) => {
        seenUrl = String(url)
        seenToken = ((init?.headers ?? {}) as Record<string, string>)['PRIVATE-TOKEN'] ?? ''
        return new Response(JSON.stringify({ id: 7, username: 'ada' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }) as typeof fetch
    })
    const ok = await gitlabHandlers['gitlab.user.current'](
      { baseUrl: 'https://gitlab.example.com/', token: 'glpat-secret' } as never,
      {} as never
    )
    expect(ok).toEqual({ ok: true, output: { username: 'ada' } })
    expect(seenUrl).toBe('https://gitlab.example.com/api/v4/user')
    expect(seenToken).toBe('glpat-secret')

    const noName = createBuiltinHandlers({
      fetch: (async () =>
        new Response(JSON.stringify({ id: 7 }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })) as typeof fetch
    })
    const rejected = await noName['gitlab.user.current'](
      { baseUrl: 'https://gitlab.example.com', token: 'glpat-secret' } as never,
      {} as never
    )
    expect(rejected.ok).toBe(false)
  })
})

describe('write paths cannot bypass the ActionGuard', () => {
  // Direct Graph write calls are legal only inside the catalog handlers, which the executor gates.
  const GRAPH_WRITE_CALLERS = new Set(['features/connectors/connector-handlers', 'outlook-write'])
  // The only raw MCP push call sites (G64): the client itself and the runtime that classifies, confirms and approves.
  const LEGACY_MCP_PUSH_CALLERS = new Set(['mcp/mcpClient', 'features/connectors/mcp-call-runtime'])

  const files = sources(MAIN).map((f) => ({
    rel: relative(MAIN, f)
      .replaceAll('\\', '/')
      .replace(/\.tsx?$/, ''),
    text: readFileSync(f, 'utf8')
  }))

  it('only the catalog handlers call the Outlook write functions', () => {
    const callers = files
      .filter((f) => /\bcreateOutlook(?:Draft|Event)\s*\(/.test(f.text))
      .map((f) => f.rel)
      .filter((rel) => !GRAPH_WRITE_CALLERS.has(rel))
    expect(callers).toEqual([])
  })

  it('LEGACY_MCP_PUSH_CALLERS is exactly mcpClient + mcp-call-runtime', () => {
    const callers = files.filter((f) => /\bpushToMcp\s*\(/.test(f.text)).map((f) => f.rel)
    expect(callers.sort()).toEqual([...LEGACY_MCP_PUSH_CALLERS].sort())
  })

  it('does not mint an approval locally: the confirm card is the only source of a proposal id', () => {
    const runtime = files.find((f) => f.rel === 'features/connectors/connector-runtime')?.text ?? ''
    expect(runtime).not.toMatch(/randomBytes/)
    expect(runtime).toMatch(/approval: outcome\.approval/)
  })

  it('G97 (S-08): only the confirm broker mints into the approval ledger the write gate spends', () => {
    const minters = files
      // Files that reach the approval ledger at all (an unrelated `ledger.mint` elsewhere is not this ledger).
      .filter((f) => /from '\.{1,2}\/[\w/.-]*approval-ledger'/.test(f.text))
      .filter((f) => /\bconnectorApprovalLedger\(\)\.mint\(|\bledger\.mint\(/.test(f.text))
      .map((f) => f.rel)
    expect(minters).toEqual(['features/connectors/connector-confirm-broker'])
  })

  it('every catalog op declares an effectClass allowed for its effect', () => {
    for (const op of CONNECTOR_CATALOG) expect(allowedClassesFor(op.effect)).toContain(op.effectClass)
  })

  it('wires the Outlook IPC writes through the connector runtime, not the raw functions', () => {
    const index = files.find((f) => f.rel === 'index')?.text ?? ''
    expect(index).not.toMatch(/\bcreateOutlook(?:Draft|Event)\s*\(/)
    expect(index).toMatch(/runConnectorWrite\(\s*'outlook\.draft\.create'/)
    expect(index).toMatch(/runConnectorWrite\(\s*'outlook\.event\.create'/)
  })
})
