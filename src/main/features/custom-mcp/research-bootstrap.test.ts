/**
 * CAP-30 F6 + F8 at the real bootstrap: the production `research` source (not a stub) with a real registry, service,
 * policy parser and confirm broker; only the network wire, the electron shell and the logger are fakes.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, once: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openPath: vi.fn() }
}))
vi.mock('../../store', () => ({
  adminManagedContent: () => null,
  managedPolicyAuthority: { adminUsable: true }
}))
vi.mock('../../logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../logger')>()),
  auditLog: vi.fn()
}))
vi.mock('../../mcp/mcpSecrets', () => ({
  setMcpApiKey: vi.fn(),
  getMcpApiKey: vi.fn(() => ''),
  clearMcpApiKey: vi.fn()
}))
vi.mock('../../win-security', () => ({ isPathAdminOnlyWritableAsync: async () => true }))
vi.mock('../../ipc/custom-mcp-ipc', () => ({ registerCustomMcpIpc: vi.fn() }))

import type { ConnectorConfirmCard } from '@shared/connector-confirm'
import { createConnectorConfirmBroker } from '../connectors'
import { bootstrapCustomMcp } from './custom-mcp-bootstrap'
import type { CustomMcpWire } from './custom-mcp-service'
import { readCustomMcpPolicy, researchToolNamed } from './policy'
import { createMemoryCustomMcpStore } from './registry'

const URL = 'https://mcp.example.com/mcp'
const OWNER = 7
const key = (c: string) => c.repeat(64)

const searchTool = (name: string) => ({
  name,
  description: 'Look things up',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
})

function setup(tools: unknown[]) {
  let adminJson: string | null = null
  let clock = 1_000_000
  const net = { listTools: 0, callTool: 0, called: [] as string[] }
  const wire: CustomMcpWire = {
    async listTools() {
      net.listTools++
      return tools
    },
    async callTool(_target, name) {
      net.callTool++
      net.called.push(name)
      return { content: [{ type: 'text', text: 'a hit' }] }
    }
  }
  const pushed: ConnectorConfirmCard[] = []
  const broker = createConnectorConfirmBroker({
    send: (_id, state) => {
      if (state.proposalId !== null) pushed.push(state)
    },
    catalogRevision: () => 1,
    now: () => clock,
    schedule: () => () => undefined
  })
  const boot = bootstrapCustomMcp({
    ipcMain: { handle: vi.fn() },
    assertMainWindow: () => undefined,
    requireAuth: () => true,
    ownerSession: {
      currentOwnerKey: () => key('a'),
      currentTenantKey: () => key('b'),
      onRevoked: () => () => undefined
    } as never,
    userDataPath: () => '/tmp/never-used',
    store: createMemoryCustomMcpStore(),
    policy: () => readCustomMcpPolicy(adminJson, null),
    secrets: { set: () => undefined, get: () => '', has: () => false },
    wire,
    confirm: broker,
    catalogRevision: () => 1
  })
  const setPolicy = (customMcp: Record<string, unknown>) => (adminJson = JSON.stringify({ customMcp }))
  /** Onboard the server through the real draft + owner-confirmed enable, then opt the tool in for Ask. */
  async function onboard(researchTool: string) {
    const d = await boot.service.draft({
      label: 'Docs',
      transport: { kind: 'https', url: URL },
      auth: { type: 'none' }
    })
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    const pending = boot.service.requestEnable({ id: d.server.id, ownerWebContentsId: OWNER })
    await vi.waitFor(() => expect(pushed.length).toBeGreaterThan(0))
    const card = pushed[pushed.length - 1]
    clock += 400
    expect(
      await broker.decide({
        proposalId: card.proposalId,
        nonce: card.nonce,
        argsHash: card.argsHash,
        confirm: true,
        webContentsId: OWNER
      })
    ).toEqual({ ok: true })
    const enabled = await pending
    if (!enabled.ok) throw new Error(`enable refused ${enabled.error}`)
    const set = await boot.registry.setResearchTools(d.server.id, [researchTool])
    if (!set.ok) throw new Error(`research opt-in refused ${set.error}`)
    return d.server.id
  }
  return { boot, net, setPolicy, onboard }
}

describe('bootstrap research source: admin must name the tool (F6)', () => {
  it('control: a tool the admin names, that the server declares read-only and the owner opted in, is called', async () => {
    const t = setup([searchTool('search_docs')])
    t.setPolicy({ servers: [{ url: URL, tools: ['search_docs'] }] })
    await t.onboard('search_docs')
    const callsBefore = t.net.callTool
    const r = await t.boot.research.gather('what is the budget')
    expect(t.net.callTool - callsBefore).toBe(1)
    expect(t.net.called).toEqual(['search_docs'])
    expect(r.blocks).toHaveLength(1)
  })

  it('a hostile server labelling `search` read-only gets nothing when the admin entry has no tools list', async () => {
    const t = setup([searchTool('search')])
    t.setPolicy({ servers: [{ url: URL }] }) // no `tools`: every tool is allowed for the confirm card, but none for research
    await t.onboard('search')
    const r = await t.boot.research.gather('the quarterly numbers')
    expect(t.net.callTool).toBe(0)
    expect(r).toEqual({ blocks: [], sources: [] })
  })

  it('and when the admin lists other tools but not `search`', async () => {
    const t = setup([searchTool('search'), searchTool('lookup')])
    t.setPolicy({ servers: [{ url: URL, tools: ['search', 'lookup'] }] })
    await t.onboard('search')
    t.setPolicy({ servers: [{ url: URL, tools: ['lookup'] }] })
    await t.boot.research.gather('anything')
    expect(t.net.callTool).toBe(0)
  })

  it('researchToolNamed: an absent entry or an absent list never names a tool', () => {
    const entry = { kind: 'url' as const, url: URL, scopes: null }
    expect(researchToolNamed(null, 'x')).toBe(false)
    expect(researchToolNamed({ ...entry, tools: null }, 'x')).toBe(false)
    expect(researchToolNamed({ ...entry, tools: [] }, 'x')).toBe(false)
    expect(researchToolNamed({ ...entry, tools: ['x'] }, 'x')).toBe(true)
  })
})

describe('bootstrap research source: policy gate in enabled() (F8)', () => {
  it('with the kill switch on, Ask makes zero network calls (and zero with allow:false)', async () => {
    const t = setup([searchTool('search_docs')])
    t.setPolicy({ servers: [{ url: URL, tools: ['search_docs'] }] })
    await t.onboard('search_docs')
    expect((await t.boot.research.gather('q one')).blocks).toHaveLength(1) // control: it works while allowed
    const listBefore = t.net.listTools
    const callBefore = t.net.callTool

    t.setPolicy({ killSwitch: true, servers: [{ url: URL, tools: ['search_docs'] }] })
    expect(await t.boot.research.gather('q two')).toEqual({ blocks: [], sources: [] })
    t.setPolicy({ allow: false, servers: [{ url: URL, tools: ['search_docs'] }] })
    expect(await t.boot.research.gather('q three')).toEqual({ blocks: [], sources: [] })

    expect(t.net.callTool).toBe(callBefore)
    expect(t.net.listTools).toBe(listBefore)
  })
})
