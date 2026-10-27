import { app } from 'electron'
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
