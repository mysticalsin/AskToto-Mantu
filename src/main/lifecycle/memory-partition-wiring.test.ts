import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import { bootMainMemoryPartitions } from './memory-partition-wiring'

const webContents = vi.hoisted(() => ({
  getAllWebContents: vi.fn((): Array<{ isDestroyed: () => boolean; send: (channel: string) => void }> => [])
}))

vi.mock('electron', async () => {
  const actual = await import('../../../__mocks__/electron')
  return { ...actual, webContents }
})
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

const state = vi.hoisted(() => ({
  deps: null as null | { onPartitionChange(change: { from: string | null; to: string | null }): void }
}))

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

import { clearHistoryReadCache } from '../history-read'
import { resetDustConversation } from '../llm/dust'

describe('memory partition wiring', () => {
  let temp = ''

  afterEach(() => {
    rmSync(temp, { recursive: true, force: true })
    webContents.getAllWebContents.mockReset()
    webContents.getAllWebContents.mockReturnValue([])
    vi.mocked(clearHistoryReadCache).mockClear()
    vi.mocked(resetDustConversation).mockClear()
  })

  it('AC-2: main owner state clears on partition change', () => {
    const send = vi.fn()
    const destroyed = vi.fn()
    const broken = vi.fn(() => {
      throw new Error('frame closed')
    })
    webContents.getAllWebContents.mockReturnValue([
      { isDestroyed: () => false, send },
      { isDestroyed: () => true, send: destroyed },
      { isDestroyed: () => false, send: broken }
    ])

    bootMainMemoryPartitions({ currentOwnerKey: () => 'owner', currentTenantKey: () => 'tenant' } as never)
    expect(() => state.deps!.onPartitionChange({ from: 'owner-a', to: 'owner-b' })).not.toThrow()

    expect(resetDustConversation).toHaveBeenCalled()
    expect(clearHistoryReadCache).toHaveBeenCalled()
    // the settings the window shows belong to the partition too
    expect(send.mock.calls).toEqual([[IPC.memoryPartitionChanged], [IPC.settingsChanged]])
    expect(destroyed).not.toHaveBeenCalled()
    expect(broken).toHaveBeenCalledOnce()
  })

  it('a partition change with no owner state and no windows does not throw', () => {
    temp = mkdtempSync(join(tmpdir(), 'asktoto-partition-wiring-'))
    webContents.getAllWebContents.mockReturnValue([])
    bootMainMemoryPartitions({ currentOwnerKey: () => null, currentTenantKey: () => null } as never)
    expect(() => state.deps!.onPartitionChange({ from: null, to: null })).not.toThrow()
    expect(resetDustConversation).toHaveBeenCalled()
    expect(clearHistoryReadCache).toHaveBeenCalled()
  })

  it('a webContents failure still leaves the direct publish as a no-throw', async () => {
    const wiring = await import('./memory-partition-wiring')
    expect(typeof wiring.publishMemoryPartitionChanged).toBe('function')
    webContents.getAllWebContents.mockImplementation(() => {
      throw new Error('app gone')
    })
    expect(() => wiring.publishMemoryPartitionChanged()).not.toThrow()
  })
})
