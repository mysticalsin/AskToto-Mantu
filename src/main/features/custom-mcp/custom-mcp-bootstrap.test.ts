import { describe, expect, it, vi } from 'vitest'
import { bootstrapCustomMcp, m365PolicyAllows } from './custom-mcp-bootstrap'
import { createMemoryCustomMcpStore } from './registry'
import { readCustomMcpPolicy, type CustomMcpPolicy } from './policy'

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

  it('registers catalog list and draft-from-catalog on the same policy', async () => {
    const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>()
    bootstrapCustomMcp({
      ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
      assertMainWindow: () => undefined,
      requireAuth: () => true,
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null, onRevoked: vi.fn() } as never,
      userDataPath: () => '/nonexistent-test-dir',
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

  it('exposes the same real policy to the Microsoft 365 card', () => {
    let policy = readCustomMcpPolicy(null, null)
    const wired = boot(() => policy)
    expect(wired.m365Allowed()).toBe(false)
    policy = readCustomMcpPolicy(admin({ allow: true, m365: { enabled: true } }), null)
    expect(wired.m365Allowed()).toBe(true)
  })
})
