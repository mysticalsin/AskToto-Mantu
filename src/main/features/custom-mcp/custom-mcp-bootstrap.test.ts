import { app } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { bootstrapCustomMcp, m365PolicyAllows } from './custom-mcp-bootstrap'
import { createMemoryCustomMcpStore } from './registry'
import type { EntraTokenSource } from './entra-auth'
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
  const boot = (policy: () => CustomMcpPolicy) =>
    bootstrapCustomMcp({
      ipcMain: { handle: vi.fn() },
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null, onRevoked: vi.fn() } as never,
      userDataPath: () => '/nonexistent-test-dir',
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

  it('registers the stdio orphan sweep on app will-quit (CAP-30 F5)', () => {
    vi.mocked(app.once).mockClear()
    boot(() => readCustomMcpPolicy(null, null))
    const call = (vi.mocked(app.once).mock.calls as unknown as Array<[string, () => void]>).find(
      ([event]) => event === 'will-quit'
    )
    expect(call).toBeDefined()
    const sweep = call![1]
    expect(() => sweep()).not.toThrow()
  })

  it('exposes the same real policy to the Microsoft 365 card', () => {
    let policy = readCustomMcpPolicy(null, null)
    const wired = boot(() => policy)
    expect(wired.m365Allowed()).toBe(false)
    policy = readCustomMcpPolicy(admin({ allow: true, m365: { enabled: true } }), null)
    expect(wired.m365Allowed()).toBe(true)
  })
})

describe('bootstrapCustomMcp passes the Entra bearer (FEATURE-MATRIX G/R7)', () => {
  const key = (c: string) => c.repeat(64)
  const API_SCOPE = 'api://00000000-0000-4000-8000-000000000001/Mcp.Read'
  const URL_OK = 'https://mcp.example.com/mcp'
  const tool = {
    name: 'search_docs',
    description: 'Search',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
  }
  const listed = (scopes: string[]) => admin({ allow: true, servers: [{ url: URL_OK, scopes }] })

  const boot = (adminJson: string, entraTokens?: EntraTokenSource) => {
    const targets: Array<{ headers: Record<string, string> }> = []
    const wired = bootstrapCustomMcp({
      ipcMain: { handle: vi.fn() },
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      ownerSession: { currentOwnerKey: () => key('a'), currentTenantKey: () => key('b'), onRevoked: vi.fn() } as never,
      userDataPath: () => '/nonexistent-test-dir',
      policy: () => readCustomMcpPolicy(adminJson, null),
      store: createMemoryCustomMcpStore(),
      secrets: { has: () => false, get: () => '', set: vi.fn(), clear: vi.fn() } as never,
      confirm: { issue: vi.fn() } as never,
      catalogRevision: () => 1,
      wire: {
        listTools: async (target: { headers: Record<string, string> }) => {
          targets.push(target)
          return [tool]
        },
        callTool: async () => ({ content: [] })
      } as never,
      ...(entraTokens ? { entraTokens } : {})
    })
    return { wired, targets }
  }
  const enable = async (t: ReturnType<typeof boot>, id: string) => {
    const policy = readCustomMcpPolicy(listed([API_SCOPE]), null)
    await t.wired.registry.update(id, (r) => ({
      ...r,
      state: 'enabled',
      allowedTools: ['search_docs'],
      policyDigest: policyDigest(policy),
      reviewToken: undefined
    }))
  }
  const draft = (t: ReturnType<typeof boot>, scope: string) =>
    t.wired.service.draft({
      label: 'Docs',
      transport: { kind: 'https', url: URL_OK },
      auth: { type: 'entra', scope }
    })

  it('mints a per-call bearer from the injected token source for exactly the listed scope', async () => {
    const token = vi.fn(async (_scope: string) => ({ ok: true as const, token: 'fake-token-0001' }))
    const t = boot(listed([API_SCOPE]), { token })
    const d = await draft(t, API_SCOPE)
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    expect(token).not.toHaveBeenCalled() // the review probe carries no bearer
    await enable(t, d.server.id)
    t.targets.length = 0
    await t.wired.service.refresh(d.server.id)
    expect(token.mock.calls).toEqual([[API_SCOPE]])
    expect(t.targets[0]?.headers).toEqual({ Authorization: 'Bearer fake-token-0001' })
  })

  it('a scope the admin did not list, or a refused scope, never reaches the token source', async () => {
    const token = vi.fn(async (_scope: string) => ({ ok: true as const, token: 'fake-token-0001' }))
    const t = boot(listed([API_SCOPE]), { token })
    for (const s of [
      'api://00000000-0000-4000-8000-000000000001/Other.Read',
      'https://graph.microsoft.com/Mail.Read',
      'https://contoso.sharepoint.com/Sites.Read',
      'https://management.azure.com/user_impersonation',
      'api://00000000-0000-4000-8000-000000000001/Files.Read.All',
      'api://00000000-0000-4000-8000-000000000001/.default'
    ]) {
      expect((await draft(t, s)).ok).toBe(false)
    }
    expect(token).not.toHaveBeenCalled()
    expect(t.targets).toHaveLength(0)
  })

  it('with no source injected the bearer is closed: review_required, never a token, no wire call', async () => {
    const t = boot(listed([API_SCOPE]))
    const d = await draft(t, API_SCOPE)
    if (!d.ok) throw new Error(`draft refused ${d.error}`)
    await enable(t, d.server.id)
    t.targets.length = 0
    const out = await t.wired.service.refresh(d.server.id)
    expect(out).toMatchObject({ ok: false, error: 'review_required' })
    expect(t.targets).toHaveLength(0)
  })
})
