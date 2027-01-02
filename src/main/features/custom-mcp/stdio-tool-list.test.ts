import { describe, expect, it, vi } from 'vitest'
import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import { createConnectorConfirmBroker } from '../connectors'
import { createCustomMcpService, type CustomMcpWire } from './custom-mcp-service'
import { readCustomMcpPolicy } from './policy'
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'
import { createStdioLauncher } from './stdio-launch'

const key = (c: string) => c.repeat(64)
const scope = { ownerKey: key('a'), tenantKey: key('b') }
const HASH = 'a'.repeat(64)
const SERVER = '/opt/srv/server'

const tool = (name: string) => ({
  name,
  description: name,
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
})

const adminWith = (entry: Record<string, unknown>): string =>
  JSON.stringify({
    customMcp: {
      allowStdio: true,
      stdioExecutables: [{ path: SERVER, sha256: HASH }],
      servers: [{ command: { path: SERVER, sha256: HASH }, ...entry }]
    }
  })

function setup(initialAdmin: string) {
  let adminJson = initialAdmin
  let clock = 1_000_000
  const calls: string[] = []
  const wire: CustomMcpWire = {
    async listTools() {
      return [tool('search_docs'), tool('list_docs')]
    },
    async callTool(_t, name) {
      calls.push(name)
      return { content: [{ type: 'text', text: 'ok' }] }
    }
  }
  const registry = createCustomMcpRegistry({
    currentScope: () => scope,
    store: createMemoryCustomMcpStore(),
    clearSecret: () => undefined,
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
    policy: () => readCustomMcpPolicy(adminJson, null, false, 'darwin'),
    secrets: { set: () => undefined, get: () => '', has: () => false },
    wire,
    stdio: createStdioLauncher({ platform: 'darwin', realpath: (p) => p, hashFile: async () => HASH, baseEnv: {} }),
    scope: () => scope,
    now: () => clock
  })
  const draft = () =>
    service.draft({
      label: 'Local',
      transport: { kind: 'stdio', executable: SERVER, args: [], env: {} },
      auth: { type: 'none' }
    })
  const enable = async (id: string, allowed?: string[]) => {
    const pending = service.requestEnable({ id, ...(allowed ? { allowedTools: allowed } : {}), ownerWebContentsId: 7 })
    let settled = false
    void pending.then(() => (settled = true))
    await vi.waitFor(() => expect(pushed.length > 0 || settled).toBe(true))
    if (pushed.length === 0) return pending
    const card = pushed.splice(0, pushed.length).at(-1) as ConnectorConfirmCard
    clock += 400
    broker.decide({
      proposalId: card.proposalId,
      nonce: card.nonce,
      argsHash: card.argsHash,
      confirm: true,
      webContentsId: 7
    })
    return pending
  }
  return { service, registry, draft, enable, calls, setAdmin: (j: string) => (adminJson = j) }
}

describe('stdio servers are limited to the admin-listed tools, default none [CAP-30 P3 toolRule]', () => {
  it('an admin command entry with tools [a] admits only a', async () => {
    const t = setup(adminWith({ tools: ['search_docs'] }))
    const d = await t.draft()
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    expect(await t.enable(d.server.id, ['list_docs'])).toMatchObject({
      ok: false,
      error: 'tool_not_allowed',
      rule: 'customMcp.toolNotListed'
    })
    const e = await t.enable(d.server.id)
    expect(e.ok && e.server.tools.filter((x) => x.allowed).map((x) => x.name)).toEqual(['search_docs'])
    expect((await t.service.callTool({ id: d.server.id, tool: 'search_docs', args: { q: 'x' } })).ok).toBe(true)
  })

  it('an entry with no tools list admits no tool at all (default none)', async () => {
    const t = setup(adminWith({}))
    const d = await t.draft()
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    // The page asks without naming tools, so the answer names the company's rule and not the input.
    expect(await t.enable(d.server.id)).toEqual({
      ok: false,
      error: 'policy_blocked',
      rule: 'customMcp.toolNotListed'
    })
    expect(await t.enable(d.server.id, ['search_docs'])).toMatchObject({
      ok: false,
      error: 'tool_not_allowed',
      rule: 'customMcp.toolNotListed'
    })
  })

  it('a tampered grant naming an unlisted tool is refused at call time and never reaches the server', async () => {
    const t = setup(adminWith({ tools: ['search_docs'] }))
    const d = await t.draft()
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    await t.enable(d.server.id)
    await t.registry.update(d.server.id, (r) => ({ ...r, allowedTools: ['search_docs', 'list_docs'] }))
    expect(await t.service.callTool({ id: d.server.id, tool: 'list_docs', args: { q: 'x' } })).toEqual({
      ok: false,
      error: 'tool_not_allowed',
      rule: 'customMcp.toolNotListed'
    })
    expect(t.calls).not.toContain('list_docs')
  })
})
