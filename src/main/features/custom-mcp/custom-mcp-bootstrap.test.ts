import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { bootstrapCustomMcp, m365PolicyAllows } from './custom-mcp-bootstrap'
import { createCustomMcpRegistry, createMemoryCustomMcpStore } from './registry'
import { policyDigest, readCustomMcpPolicy, type CustomMcpPolicy } from './policy'

vi.mock('electron')

const admin = (block: unknown): string => JSON.stringify({ customMcp: block })

describe('Microsoft 365 policy source (REVIEW-S1419-P2-4)', () => {
  it('is off by default, on only when the admin enables it, and off under the kill switch', () => {
    expect(m365PolicyAllows(() => readCustomMcpPolicy(null, null))).toBe(false)
    expect(m365PolicyAllows(() => readCustomMcpPolicy(admin({ allow: true, m365: { enabled: true } }), null))).toBe(
      true
    )
    expect(m365PolicyAllows(() => readCustomMcpPolicy(admin({ allow: true, m365: { enabled: false } }), null))).toBe(
      false
    )
    expect(
      m365PolicyAllows(() =>
        readCustomMcpPolicy(admin({ allow: true, killSwitch: true, m365: { enabled: true } }), null)
      )
    ).toBe(false)
  })

  it('fails closed when the policy cannot be read', () => {
    expect(
      m365PolicyAllows(() => {
        throw new Error('unreadable')
      })
    ).toBe(false)
  })
})

describe('bootstrapCustomMcp wiring (REVIEW-S1419-P3-1)', () => {
  const stopOwnServers = vi.fn()
  const boot = (policy?: () => CustomMcpPolicy, userData = '/nonexistent-test-dir') =>
    bootstrapCustomMcp({
      ipcMain: { handle: vi.fn() },
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null, onRevoked: vi.fn() } as never,
      userDataPath: () => userData,
      stopOwnServers,
      policy,
      store: createMemoryCustomMcpStore(),
      secrets: { has: () => false, get: () => null, set: vi.fn(), clear: vi.fn() } as never,
      confirm: { issue: vi.fn() } as never,
      catalogRevision: () => 1
    })

  it('hands the Ask dispatch a research source that does nothing without an owner session', async () => {
    const wired = boot(() => readCustomMcpPolicy(null, null))
    expect(typeof wired.research.gather).toBe('function')
    expect(await wired.research.gather('a typed question')).toEqual({ blocks: [], sources: [] })
  })

  it('tells what a ticked tool and the knowledge server found while a slow tool is still at work', async () => {
    const quick = 'https://docs.example/mcp'
    const slow = 'https://wiki.example/mcp'
    const knowledge = 'https://knowledge.example/mcp'
    const policy = readCustomMcpPolicy(
      admin({ servers: [{ url: quick }, { url: slow }, { url: knowledge, catalog: 'company-brain' }] }),
      null
    )
    const store = createMemoryCustomMcpStore()
    const scope = { ownerKey: 'a'.repeat(64), tenantKey: 'b'.repeat(64) }
    const rows = createCustomMcpRegistry({ currentScope: () => scope, store, clearSecret: vi.fn() })
    const on = (url: string, more: object) =>
      rows.create({
        label: 'Docs',
        transport: { kind: 'https', url },
        auth: { type: 'none' },
        state: 'enabled',
        health: 'healthy',
        tools: [
          {
            name: 'search_docs',
            description: 'Looks something up',
            effect: 'read',
            inputDigest: 'd',
            required: ['query'],
            properties: ['query'],
            closed: true
          }
        ],
        allowedTools: ['search_docs'],
        catalogRevision: 1,
        toolsFingerprint: 'f',
        policyDigest: policyDigest(policy),
        ...more
      } as never)
    for (const url of [quick, slow]) await on(url, { researchTools: ['search_docs'] })
    await on(knowledge, { catalogId: 'company-brain' })
    const callTool = vi.fn(async (target: { url?: string }) =>
      target.url === slow
        ? new Promise<never>(() => {})
        : { content: [{ type: 'text', text: target.url === quick ? 'quick find' : 'company fact' }] }
    )
    const { research } = bootstrapCustomMcp({
      ipcMain: { handle: vi.fn() },
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      ownerSession: {
        currentOwnerKey: () => scope.ownerKey,
        currentTenantKey: () => scope.tenantKey,
        onRevoked: vi.fn()
      } as never,
      userDataPath: () => '/nonexistent-test-dir',
      stopOwnServers,
      policy: () => policy,
      wire: { listTools: vi.fn(), callTool: callTool as never },
      store,
      secrets: { has: () => false, get: () => null, set: vi.fn(), clear: vi.fn() } as never,
      confirm: { issue: vi.fn() } as never,
      catalogRevision: () => 1
    })
    const stop = new AbortController()
    const found: string[] = []
    const all = research.gather('a typed question', stop.signal, (part) => found.push(...part.blocks))
    await vi.waitFor(() => expect(found).toHaveLength(2), { timeout: 15_000 })
    expect(found.join()).toContain('quick find')
    expect(found.join()).toContain('company fact')
    expect(callTool).toHaveBeenCalledTimes(3)
    stop.abort()
    await all
  })

  it('registers catalog list and draft-from-catalog on the same policy', async () => {
    const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>()
    bootstrapCustomMcp({
      ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
      assertMainWindow: () => undefined,
      requireAuth: () => true,
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null, onRevoked: vi.fn() } as never,
      userDataPath: () => '/nonexistent-test-dir',
      stopOwnServers,
      policy: () =>
        readCustomMcpPolicy(
          admin({
            servers: [
              { url: 'https://tiles.example/canary-url-path-9f3a', label: 'Acme refs', catalog: 'spotlight-ref' }
            ]
          }),
          null
        ),
      store: createMemoryCustomMcpStore(),
      secrets: { has: () => false, get: () => null, set: vi.fn(), clear: vi.fn() } as never,
      confirm: { issue: vi.fn() } as never,
      catalogRevision: () => 1
    })
    expect(handlers.has('custom-mcp:catalog')).toBe(true)
    expect(handlers.has('custom-mcp:draft-from-catalog')).toBe(true)
    const listed = await handlers.get('custom-mcp:catalog')!({}, undefined)
    expect(listed).toMatchObject({
      ok: true,
      entries: [expect.objectContaining({ label: 'Acme refs', target: 'tiles.example', catalogId: 'spotlight-ref' })]
    })
    expect(JSON.stringify(listed)).not.toContain('canary-url-path-9f3a')
    expect(await handlers.get('custom-mcp:draft-from-catalog')!({}, { key: 'a'.repeat(24) })).toEqual({
      ok: false,
      error: 'not_found'
    })
  })

  /** The page of a signed-in person, whose company approves one server. Nothing answers at its address. */
  const signedIn = (approved: () => object) => {
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    bootstrapCustomMcp({
      ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
      assertMainWindow: () => undefined,
      requireAuth: () => true,
      ownerSession: {
        currentOwnerKey: () => 'a'.repeat(64),
        currentTenantKey: () => 'b'.repeat(64),
        onRevoked: vi.fn()
      } as never,
      userDataPath: () => '/nonexistent-test-dir',
      stopOwnServers,
      policy: () => readCustomMcpPolicy(admin({ servers: [{ catalog: 'spotlight-ref', ...approved() }] }), null),
      wire: { listTools: async () => Promise.reject(new Error('offline')), callTool: vi.fn() },
      store: createMemoryCustomMcpStore(),
      secrets: { has: () => false, get: () => null, set: vi.fn(), clear: vi.fn() } as never,
      confirm: { issue: vi.fn() } as never,
      catalogRevision: () => 1
    })
    const catalog = async () => (await handlers.get('custom-mcp:catalog')!({})) as { entries: Array<{ key: string }> }
    const connect = async (key?: string) =>
      handlers.get('custom-mcp:draft-from-catalog')!(
        {},
        { key: key ?? (await catalog()).entries[0]!.key, auth: { type: 'none' } }
      )
    return { catalog, connect, list: () => handlers.get('custom-mcp:list')!({}) }
  }

  it('keeps the catalog id through a failed first check, and offers the server again once the company moved it', async () => {
    let url = 'https://tiles.example/mcp'
    const { catalog, connect, list } = signedIn(() => ({ url }))
    expect(await connect()).toMatchObject({ ok: false, error: 'probe_failed' })
    expect(await list()).toMatchObject({ servers: [{ state: 'draft', catalogId: 'spotlight-ref' }] })
    expect(await catalog()).toMatchObject({
      entries: [{ added: true }],
      ownServersRule: 'customMcp.serverNotListed'
    })

    url = 'https://moved.example/mcp'
    expect((await catalog()).entries[0]).not.toHaveProperty('added')
    await connect()
    expect(await list()).toMatchObject({
      servers: [
        { state: 'policy_blocked', target: 'tiles.example' },
        { state: 'draft', target: 'moved.example', catalogId: 'spotlight-ref' }
      ]
    })
  })

  it('offers the server again at once when the company changed the scope of its sign-in', async () => {
    let scope = 'Read'
    const { catalog, connect, list } = signedIn(() => ({
      url: 'https://tiles.example/mcp',
      scopes: [`api://0c0ffee0-9f3a-4b2c-8d1e-aabbccddeeff/${scope}`]
    }))
    const blocked = { state: 'policy_blocked', rule: 'customMcp.scopeNotListed' }
    await connect()
    const [tile] = (await catalog()).entries
    expect(tile).toMatchObject({ auth: 'entra', added: true })
    scope = 'Query'
    expect((await catalog()).entries[0]).not.toHaveProperty('added')
    await connect()
    expect(await list()).toMatchObject({ servers: [blocked, { state: 'draft' }] })
    // The page can be older than the change: its key is the same, and so is what Connect does.
    scope = 'Search'
    await connect(tile!.key)
    expect(await list()).toMatchObject({ servers: [blocked, blocked, { state: 'draft' }] })
  })

  it("asks the policy again each time for the rule against a person's own servers, and closes when it cannot", async () => {
    let policy = (): CustomMcpPolicy => readCustomMcpPolicy(null, null)
    const wired = boot(() => policy())
    stopOwnServers.mockClear()
    expect(await wired.ownServersRule()).toBeNull()
    expect(stopOwnServers).not.toHaveBeenCalled()
    policy = () => readCustomMcpPolicy(admin({ allow: false }), null)
    expect(await wired.ownServersRule()).toBe('customMcp.allow')
    expect(stopOwnServers).toHaveBeenCalledTimes(1)
    policy = () => {
      throw new Error('unreadable')
    }
    expect(await wired.ownServersRule()).toBe('customMcp.invalid')
    expect(stopOwnServers).toHaveBeenCalledTimes(2)
  })

  it('sees a per-user file that arrived after the start', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'own-servers-'))
    const wired = boot(undefined, userData)
    expect(await wired.ownServersRule()).toBeNull()
    writeFileSync(join(userData, 'managed-config.json'), admin({ killSwitch: true }))
    expect(await wired.ownServersRule()).toBe('customMcp.killSwitch')
  })

  it('exposes the same real policy to the Microsoft 365 card', () => {
    let policy = readCustomMcpPolicy(null, null)
    const wired = boot(() => policy)
    expect(wired.m365Allowed()).toBe(false)
    policy = readCustomMcpPolicy(admin({ allow: true, m365: { enabled: true } }), null)
    expect(wired.m365Allowed()).toBe(true)
  })
})
