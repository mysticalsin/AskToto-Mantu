/**
 * AUDIT3-N6: the Microsoft 365 card's policy answer must follow the per-user managed file as it is NOW, not a copy
 * cached by the last custom-MCP call. Production path (no injected policy): the admin layer comes from the store.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('../../store', () => ({
  adminManagedContent: () => JSON.stringify({ customMcp: { allow: true, m365: { enabled: true } } }),
  managedPolicyAuthority: { adminUsable: true }
}))

import { bootstrapCustomMcp } from './custom-mcp-bootstrap'
import { createMemoryCustomMcpStore } from './registry'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

describe('m365Allowed reads the per-user managed file at call time', () => {
  it('a user kill switch written after boot denies at once, and removing it allows again', () => {
    const dir = mkdtempSync(join(tmpdir(), 'synthetic-m365-user-layer-'))
    dirs.push(dir)
    const wired = bootstrapCustomMcp({
      ipcMain: { handle: vi.fn() },
      assertMainWindow: vi.fn(),
      requireAuth: () => true,
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null, onRevoked: vi.fn() } as never,
      userDataPath: () => dir,
      store: createMemoryCustomMcpStore(),
      secrets: { has: () => false, get: () => null, set: vi.fn(), clear: vi.fn() } as never,
      confirm: { issue: vi.fn() } as never,
      catalogRevision: () => 1
    })
    expect(wired.m365Allowed()).toBe(true)
    writeFileSync(join(dir, 'managed-config.json'), JSON.stringify({ customMcp: { killSwitch: true } }))
    expect(wired.m365Allowed()).toBe(false)
    writeFileSync(join(dir, 'managed-config.json'), JSON.stringify({ customMcp: { m365: { enabled: false } } }))
    expect(wired.m365Allowed()).toBe(false)
    writeFileSync(join(dir, 'managed-config.json'), '{}')
    expect(wired.m365Allowed()).toBe(true)
    // an unparseable user file fails closed
    writeFileSync(join(dir, 'managed-config.json'), '{not json')
    expect(wired.m365Allowed()).toBe(false)
  })
})
