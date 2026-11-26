import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { trackDecryptedTemp } from '../decrypted-temps'
import { clearHistoryReadCache } from '../history-read'
import { bootMainMemoryPartitions } from './memory-partition-wiring'

const state = vi.hoisted(() => ({
  deps: null as null | { onPartitionChange(change: { from: string | null; to: string | null }): void }
}))

vi.mock('electron')
vi.mock('../auth', () => ({
  authSessionGeneration: vi.fn(() => 1),
  authStatus: vi.fn(() => ({ signedIn: true })),
  requireAuth: vi.fn(() => true),
  sessionTenant: { settle: vi.fn(async () => undefined) }
}))
vi.mock('../credential-account-switch', () => ({
  ownerRecordStore: () => ({ read: async () => null, write: async () => undefined })
}))
vi.mock('../history-read', () => ({ clearHistoryReadCache: vi.fn() }))
vi.mock('../llm/dust', () => ({ resetDustConversation: vi.fn() }))
vi.mock('../logger', () => ({ auditLog: vi.fn() }))
vi.mock('../memory-partition/partition-ledger', () => ({ fileLedgerIo: () => ({}) }))
vi.mock('../memory-partition/boot', () => ({
  bootMemoryPartitions: vi.fn((deps) => {
    state.deps = deps
    return {
      activate: vi.fn(async () => ({ status: 'signed-out' })),
      access: vi.fn(),
      verifiedScope: vi.fn(() => null),
      onChange: vi.fn(() => () => undefined)
    }
  })
}))

describe('memory partition wiring', () => {
  let temp = ''

  afterEach(() => {
    rmSync(temp, { recursive: true, force: true })
  })

  it('a partition change removes every decrypted temp copy, with the History cache', async () => {
    temp = mkdtempSync(join(tmpdir(), 'asktoto-partition-wiring-'))
    const a1 = join(temp, 'a1.md')
    const b1 = join(temp, 'b1.md')
    writeFileSync(a1, 'cleartext')
    writeFileSync(b1, 'cleartext')
    trackDecryptedTemp(join(temp, 'meetings', 'a.md'), a1)
    trackDecryptedTemp(join(temp, 'meetings', 'b.md'), b1)

    bootMainMemoryPartitions({ currentOwnerKey: () => 'owner', currentTenantKey: () => 'tenant' } as never)
    state.deps!.onPartitionChange({ from: 'p1', to: null })

    await vi.waitFor(() => {
      expect(existsSync(a1)).toBe(false)
      expect(existsSync(b1)).toBe(false)
    })
    expect(clearHistoryReadCache).toHaveBeenCalled()
  })
})
