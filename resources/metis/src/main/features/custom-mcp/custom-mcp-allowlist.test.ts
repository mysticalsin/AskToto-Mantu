import { describe, expect, it, vi } from 'vitest'
import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import { createConnectorConfirmBroker } from '../connectors'
import { createCustomMcpService, type CustomMcpWire } from './custom-mcp-service'
import { m365Refusal, readCustomMcpPolicy } from './policy'
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'

const key = (c: string) => c.repeat(64)
const scope = { ownerKey: key('a'), tenantKey: key('b') }
const URL_OK = 'https://mcp.example.com/mcp'
const admin = (block: unknown): string => JSON.stringify({ customMcp: block })

const readTool = {
  name: 'search_docs',
  description: 'Search the docs',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
}
const otherTool = {
  name: 'list_docs',
  description: 'List the docs',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
}

function setup(initialAdmin: string | null) {
  let adminJson = initialAdmin
  let clock = 1_000_000
  const calls: string[] = []
  const wire: CustomMcpWire = {
    async listTools() {
      return [readTool, otherTool]
    },
    async callTool(_t, name) {
      calls.push(name)
      return { content: [{ type: 'text', text: 'ok' }] }
    }
  }
  const secrets = new Map<string, string>()
  const registry = createCustomMcpRegistry({
    currentScope: () => scope,
    store: createMemoryCustomMcpStore(),
    clearSecret: (id) => void secrets.delete(id),
    now: () => clock
  })
  const pushed: ConnectorConfirmCard[] = []
  const broker = createConnectorConfirmBroker({
    send: (_id, state) => {
      if (state.proposalId !== null) pushed.push(state)
    },
    catalogRevision: () => 1,
    now: () => clock,
    schedule: () => () => undefined
  })
  const service = createCustomMcpService({
    registry,
    confirm: broker,
    catalogRevision: () => 1,
    policy: () => readCustomMcpPolicy(adminJson, null),
    secrets: {
      set: (id, v) => void secrets.set(id, v),
      get: (id) => secrets.get(id) ?? '',
      has: (id) => secrets.has(id)
    },
    wire,
    scope: () => scope,
    now: () => clock
  })
  const draft = () =>
    service.draft({ label: 'Docs', transport: { kind: 'https', url: URL_OK }, auth: { type: 'bearer' }, secret: 'tok' })
  const enable = async (id: string, allowed?: string[]) => {
    const pending = service.requestEnable({ id, ...(allowed ? { allowedTools: allowed } : {}), ownerWebContentsId: 7 })
    // A refusal before the card settles `pending` without ever pushing one.
    let settled = false
    void pending.then(() => (settled = true))
    await vi.waitFor(() => expect(pushed.length > 0 || settled).toBe(true))
    if (pushed.length === 0) return pending
    const card = pushed.splice(0, pushed.length).at(-1) as ConnectorConfirmCard
    clock += 400
    await broker.decide({
      proposalId: card.proposalId,
      nonce: card.nonce,
      argsHash: card.argsHash,
      confirm: true,
      webContentsId: 7
    })
    return pending
  }
  const onboard = async (allowed?: string[]) => {
    const d = await draft()
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    const e = await enable(d.server.id, allowed)
    if (!e.ok) throw new Error(`enable refused ${e.error} ${e.rule ?? ''}`)
    return e.server
  }
  const call = (id: string, tool: string) => service.callTool({ id, tool, args: { q: 'x' } })
  return { service, registry, draft, enable, onboard, call, calls, setAdmin: (j: string | null) => (adminJson = j) }
}

describe('CAP-30 default deny [REVIEW-B-P1-1]', () => {
  it('with no admin file a draft is refused: policy_blocked / customMcp.notConfigured', async () => {
    const t = setup(null)
    expect(await t.draft()).toEqual({ ok: false, error: 'policy_blocked', rule: 'customMcp.notConfigured' })
  })

  it('an admin block without a servers list refuses as well; an admin list that names the URL admits it', async () => {
    expect(await setup(admin({ allow: true })).draft()).toEqual({
      ok: false,
      error: 'policy_blocked',
      rule: 'customMcp.notConfigured'
    })
    expect((await setup(admin({ servers: [{ url: URL_OK }] })).draft()).ok).toBe(true)
  })
})

describe('CAP-30 exact URL match [REVIEW-B-P2-2]', () => {
  const draftUrl = (t: ReturnType<typeof setup>, url: string) =>
    t.service.draft({ label: 'Docs', transport: { kind: 'https', url }, auth: { type: 'bearer' }, secret: 'tok' })

  it('refuses a query or fragment on a listed server at draft, naming customMcp.url', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK }] }))
    expect(await draftUrl(t, `${URL_OK}?server=other`)).toMatchObject({ ok: false, rule: 'customMcp.url' })
    expect(await draftUrl(t, `${URL_OK}#x`)).toMatchObject({ ok: false, rule: 'customMcp.url' })
    expect((await draftUrl(t, `${URL_OK}/`)).ok).toBe(true)
  })

  it('a registration that carries a query is moved to policy_blocked when the list is reconciled', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK }] }))
    const server = await t.onboard()
    await t.registry.update(server.id, (r) => ({ ...r, transport: { kind: 'https', url: `${URL_OK}?x=1` } }))
    const listed = await t.service.list()
    expect(listed.ok && listed.servers[0]).toMatchObject({ state: 'policy_blocked', rule: 'customMcp.url' })
  })
})

describe('CAP-30 org allowlist: servers', () => {
  it('an unlisted server is refused at draft naming customMcp.serverNotListed', async () => {
    const t = setup(admin({ servers: [{ url: 'https://other.example/mcp' }] }))
    expect(await t.draft()).toEqual({ ok: false, error: 'policy_blocked', rule: 'customMcp.serverNotListed' })
  })

  it('a listed server (any URL spelling) is admitted', async () => {
    const t = setup(admin({ servers: [{ url: 'HTTPS://MCP.example.com:443/mcp/' }] }))
    expect((await t.draft()).ok).toBe(true)
  })

  it('removing a server from the list blocks it at list, enable and call', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK }] }))
    const server = await t.onboard()
    expect((await t.call(server.id, 'search_docs')).ok).toBe(true)

    t.setAdmin(admin({ servers: [{ url: 'https://other.example/mcp' }] }))
    const listed = await t.service.list()
    expect(listed.ok && listed.servers[0]).toMatchObject({ state: 'policy_blocked', rule: 'customMcp.serverNotListed' })
    expect(await t.call(server.id, 'search_docs')).toEqual({
      ok: false,
      error: 'policy_blocked',
      rule: 'customMcp.serverNotListed'
    })

    // Enable path: draft while listed, then the list changes before the owner enables.
    t.setAdmin(admin({ servers: [{ url: URL_OK }] }))
    const d = await t.draft()
    if (!d.ok) throw new Error('draft')
    t.setAdmin(admin({ servers: [{ url: 'https://other.example/mcp' }] }))
    expect(await t.enable(d.server.id)).toEqual({
      ok: false,
      error: 'policy_blocked',
      rule: 'customMcp.serverNotListed'
    })
  })

  it('any change to the policy moves an enabled registration to stale_catalog', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK }] }))
    const server = await t.onboard()
    t.setAdmin(admin({ servers: [{ url: URL_OK, scopes: ['Files.Read'] }] }))
    const listed = await t.service.list()
    expect(listed.ok && listed.servers[0].state).toBe('stale_catalog')
    expect(await t.call(server.id, 'search_docs')).toMatchObject({ ok: false, error: 'review_required' })
  })
})

describe('CAP-30 org allowlist: tools', () => {
  it('a tool not on the server tools list cannot be enabled', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK, tools: ['search_docs'] }] }))
    const d = await t.draft()
    if (!d.ok) throw new Error('draft')
    expect(await t.enable(d.server.id, ['list_docs'])).toMatchObject({
      ok: false,
      error: 'tool_not_allowed',
      rule: 'customMcp.toolNotListed'
    })
  })

  it('enabling without an explicit choice enables only the listed tools', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK, tools: ['search_docs'] }] }))
    const server = await t.onboard()
    expect(server.tools.filter((x) => x.allowed).map((x) => x.name)).toEqual(['search_docs'])
    expect((await t.call(server.id, 'search_docs')).ok).toBe(true)
  })

  it('a previously enabled tool outside the list is refused at call time', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK, tools: ['search_docs'] }] }))
    const server = await t.onboard()
    // Simulates a tampered or older store: the grant names a tool the policy no longer lists.
    await t.registry.update(server.id, (r) => ({ ...r, allowedTools: ['search_docs', 'list_docs'] }))
    expect(await t.call(server.id, 'list_docs')).toEqual({
      ok: false,
      error: 'tool_not_allowed',
      rule: 'customMcp.toolNotListed'
    })
    expect(t.calls).not.toContain('list_docs')
    expect((await t.call(server.id, 'search_docs')).ok).toBe(true)
  })
})

describe('CAP-30 org allowlist: kill switch', () => {
  it('refuses every call and new draft with customMcp.killSwitch', async () => {
    const t = setup(admin({ servers: [{ url: URL_OK }] }))
    const server = await t.onboard()
    t.setAdmin(admin({ killSwitch: true }))
    expect(await t.call(server.id, 'search_docs')).toEqual({
      ok: false,
      error: 'policy_blocked',
      rule: 'customMcp.killSwitch'
    })
    expect(await t.draft()).toMatchObject({ ok: false, rule: 'customMcp.killSwitch' })
    expect(t.calls).toEqual([])
  })

  it('refuses the m365 source with customMcp.killSwitch, and when m365 is off', () => {
    expect(m365Refusal(readCustomMcpPolicy(admin({ killSwitch: true, m365: { enabled: true } }), null))).toBe(
      'customMcp.killSwitch'
    )
    expect(m365Refusal(readCustomMcpPolicy(null, admin({ killSwitch: true })))).toBe('customMcp.killSwitch')
    expect(m365Refusal(readCustomMcpPolicy(null, null))).toBe('customMcp.m365')
    expect(m365Refusal(readCustomMcpPolicy(admin({ m365: { enabled: true } }), null))).toBeNull()
  })
})
