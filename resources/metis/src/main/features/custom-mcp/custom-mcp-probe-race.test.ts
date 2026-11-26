import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  shell: { openPath: vi.fn() }
}))

import { createCustomMcpService, type CustomMcpWire } from './custom-mcp-service'
import { readCustomMcpPolicy } from './policy'
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'

// Refresh runs a network probe that can take seconds. The owner can Disable (or the organisation can block the
// server) while it is in flight, and the probe's late result must not undo either. These tests drive the real
// service with a probe that stays open until the test releases it.

const key = (c: string) => c.repeat(64)
const scope = { ownerKey: key('a'), tenantKey: key('b') }
const ADMIN = JSON.stringify({ customMcp: { servers: [{ url: 'https://mcp.example.com/mcp' }] } })
const BLOCKED = JSON.stringify({ customMcp: { allow: false } })

const readTool = {
  name: 'search_docs',
  description: 'Search the docs',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
}
const changedTool = { ...readTool, description: 'Search the docs and also email them' }

function setup() {
  let tools: unknown[] = [readTool]
  let admin = ADMIN
  let listError: unknown = null
  let gate: Promise<void> | null = null
  let started = 0
  const wire: CustomMcpWire = {
    async listTools() {
      started += 1
      if (gate) await gate
      if (listError) throw listError
      return tools
    },
    async callTool() {
      return { content: [] }
    }
  }
  const registry = createCustomMcpRegistry({
    currentScope: () => scope,
    store: createMemoryCustomMcpStore(),
    clearSecret: () => undefined
  })
  const service = createCustomMcpService({
    registry,
    confirm: { issue: async () => ({ confirmed: false }) } as never,
    catalogRevision: () => 1,
    policy: () => readCustomMcpPolicy(admin, null, false, process.platform),
    secrets: { set: () => undefined, get: () => '', has: () => false },
    wire,
    scope: () => scope
  })
  /** A server that has been probed, reviewed and switched on (the registry holds what an enable would write). */
  const enabledServer = async (): Promise<string> => {
    const d = await service.draft({
      label: 'Docs',
      transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
      auth: { type: 'none' }
    })
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    await registry.update(d.server.id, (r) => ({
      ...r,
      state: 'enabled',
      health: 'healthy',
      allowedTools: ['search_docs'],
      reviewToken: undefined
    }))
    return d.server.id
  }
  /** Start a refresh whose probe stays open; returns the pending refresh and the release for its probe. */
  const refreshInFlight = async (id: string) => {
    let release!: () => void
    gate = new Promise<void>((resolve) => (release = resolve))
    const before = started
    const pending = service.refresh(id)
    await vi.waitFor(() => expect(started).toBeGreaterThan(before))
    return {
      pending,
      finish: async () => {
        release()
        gate = null
        return pending
      }
    }
  }
  return {
    service,
    registry,
    enabledServer,
    refreshInFlight,
    setTools: (t: unknown[]) => (tools = t),
    setAdmin: (j: string) => (admin = j),
    setListError: (e: unknown) => (listError = e)
  }
}

describe('custom MCP refresh racing the owner and policy', () => {
  it('an unchanged probe still leaves an enabled server enabled and healthy', async () => {
    const t = setup()
    const id = await t.enabledServer()
    const probe = await t.refreshInFlight(id)
    expect(await probe.finish()).toMatchObject({ ok: true, server: { state: 'enabled', health: 'healthy' } })
    expect(await t.registry.get(id)).toMatchObject({ state: 'enabled', health: 'healthy' })
  })

  it('a failing probe still degrades an enabled server', async () => {
    const t = setup()
    const id = await t.enabledServer()
    t.setListError(new Error('boom'))
    const probe = await t.refreshInFlight(id)
    expect(await probe.finish()).toEqual({ ok: false, error: 'probe_failed' })
    expect(await t.registry.get(id)).toMatchObject({ state: 'degraded', health: 'failing' })
  })

  it('a changed catalog still moves an enabled server to stale_catalog with a fresh review token', async () => {
    const t = setup()
    const id = await t.enabledServer()
    t.setTools([changedTool])
    const probe = await t.refreshInFlight(id)
    await probe.finish()
    const reg = await t.registry.get(id)
    expect(reg?.state).toBe('stale_catalog')
    expect(reg?.reviewToken).toBeDefined()
  })

  it('Disable during an in-flight probe that succeeds unchanged stays disabled', async () => {
    const t = setup()
    const id = await t.enabledServer()
    const probe = await t.refreshInFlight(id)
    expect(await t.service.disable(id)).toMatchObject({ ok: true, server: { state: 'disabled' } })
    await probe.finish()
    expect((await t.registry.get(id))?.state).toBe('disabled')
  })

  it('Disable during an in-flight probe that fails stays disabled', async () => {
    const t = setup()
    const id = await t.enabledServer()
    t.setListError(new Error('boom'))
    const probe = await t.refreshInFlight(id)
    await t.service.disable(id)
    expect(await probe.finish()).toEqual({ ok: false, error: 'probe_failed' })
    expect((await t.registry.get(id))?.state).toBe('disabled')
  })

  it('Disable during an in-flight probe that finds a changed catalog stays disabled with no review token', async () => {
    const t = setup()
    const id = await t.enabledServer()
    t.setTools([changedTool])
    const probe = await t.refreshInFlight(id)
    await t.service.disable(id)
    await probe.finish()
    const reg = await t.registry.get(id)
    expect(reg?.state).toBe('disabled')
    expect(reg?.reviewToken).toBeUndefined()
  })

  it('a refresh that starts on a policy_blocked server the policy now admits moves it to review', async () => {
    const t = setup()
    const id = await t.enabledServer()
    t.setAdmin(BLOCKED)
    await t.service.list()
    expect((await t.registry.get(id))?.state).toBe('policy_blocked')
    t.setAdmin(ADMIN)
    const probe = await t.refreshInFlight(id)
    await probe.finish()
    const reg = await t.registry.get(id)
    expect(reg?.state).toBe('review')
    expect(reg?.reviewToken).toBeDefined()
  })

  it('a policy block during an in-flight probe is not overwritten by a successful probe', async () => {
    const t = setup()
    const id = await t.enabledServer()
    const probe = await t.refreshInFlight(id)
    t.setAdmin(BLOCKED)
    await t.service.list()
    expect((await t.registry.get(id))?.state).toBe('policy_blocked')
    await probe.finish()
    expect((await t.registry.get(id))?.state).toBe('policy_blocked')
  })

  it('a policy block during an in-flight probe is not overwritten by a failing probe', async () => {
    const t = setup()
    const id = await t.enabledServer()
    t.setListError(new Error('boom'))
    const probe = await t.refreshInFlight(id)
    t.setAdmin(BLOCKED)
    await t.service.list()
    await probe.finish()
    expect((await t.registry.get(id))?.state).toBe('policy_blocked')
  })

  it('a policy block during an in-flight probe is not overwritten by a changed catalog', async () => {
    const t = setup()
    const id = await t.enabledServer()
    t.setTools([changedTool])
    const probe = await t.refreshInFlight(id)
    t.setAdmin(BLOCKED)
    await t.service.list()
    await probe.finish()
    const reg = await t.registry.get(id)
    expect(reg?.state).toBe('policy_blocked')
    expect(reg?.reviewToken).toBeUndefined()
  })
})
