import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { purgeDecryptedTemps, takeDecryptedTemps, trackDecryptedTemp } from './decrypted-temps'
import { bootMainMemoryPartitions } from './lifecycle/memory-partition-wiring'
import { removeMeetingFile } from './meeting-files'

const harness = vi.hoisted(() => ({
  onChange: null as null | (() => void),
  clearHistory: vi.fn(),
  resetDust: vi.fn()
}))

vi.mock('electron')
vi.mock('./auth', () => ({
  authSessionGeneration: vi.fn(() => 1),
  authStatus: vi.fn(() => ({ signedIn: true })),
  requireAuth: vi.fn(() => true),
  sessionTenant: { settle: vi.fn(async () => undefined) }
}))
vi.mock('./credential-account-switch', () => ({
  ownerRecordStore: () => ({ read: async () => null, write: async () => undefined })
}))
vi.mock('./history-read', () => ({ clearHistoryReadCache: harness.clearHistory }))
vi.mock('./llm/dust', () => ({ resetDustConversation: harness.resetDust }))
vi.mock('./memory-partition/partition-ledger', () => ({ fileLedgerIo: () => ({}) }))
vi.mock('./memory-partition/boot', () => ({
  bootMemoryPartitions: (deps: { onPartitionChange: () => void }) => {
    harness.onChange = deps.onPartitionChange
    return {
      activate: async () => ({ status: 'signed-out' }),
      access: () => undefined,
      verifiedScope: () => null,
      onChange: () => () => undefined
    }
  }
}))

describe('decrypted meeting temps', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
    roots.length = 0
    harness.onChange = null
    harness.clearHistory.mockClear()
    harness.resetDust.mockClear()
    takeDecryptedTemps()
  })

  function scratch(prefix: string): string {
    const root = mkdtempSync(join(tmpdir(), prefix))
    roots.push(root)
    return root
  }

  function tempFile(name: string): string {
    const path = join(scratch('metis-cleartext-'), name)
    writeFileSync(path, 'cleartext')
    return path
  }

  /** A directory makes `rm` reject without `recursive`, the same class of miss as a file still open. */
  function heldOpen(root: string): string {
    const held = join(root, 'held-open')
    mkdirSync(held)
    writeFileSync(join(held, 'locked.txt'), 'cleartext')
    return held
  }

  function bootPartitions(): void {
    bootMainMemoryPartitions({
      currentOwnerKey: () => 'owner',
      currentTenantKey: () => 'tenant'
    })
    expect(harness.onChange).toEqual(expect.any(Function))
  }

  it('drops one meeting temp and leaves another meeting temp', async () => {
    const first = tempFile('one.md')
    const second = tempFile('two.md')
    trackDecryptedTemp('/meetings/one.md', first)
    trackDecryptedTemp('/meetings/two.md', second)
    await purgeDecryptedTemps('/meetings/one.md')
    expect(() => readFileSync(first, 'utf8')).toThrow()
    expect(readFileSync(second, 'utf8')).toBe('cleartext')
    await purgeDecryptedTemps()
    expect(() => readFileSync(second, 'utf8')).toThrow()
  })

  it('resolves when one temp cannot be removed and still deletes the others', async () => {
    const root = scratch('metis-cleartext-')
    const held = heldOpen(root)
    const gone = join(root, 'gone.md')
    writeFileSync(gone, 'cleartext')
    const other = tempFile('other.md')
    const meeting = join(root, 'one.md')
    trackDecryptedTemp(meeting, held)
    trackDecryptedTemp(meeting, gone)
    trackDecryptedTemp(join(root, 'two.md'), other)

    await expect(purgeDecryptedTemps(meeting)).resolves.toBeUndefined()

    expect(existsSync(gone)).toBe(false)
    expect(existsSync(held)).toBe(true)
    expect(readFileSync(join(held, 'locked.txt'), 'utf8')).toBe('cleartext')
    expect(readFileSync(other, 'utf8')).toBe('cleartext')
  })

  it('removing a meeting file deletes its temps and leaves another meeting temp', async () => {
    const folder = scratch('metis-meetings-')
    const copies = scratch('metis-cleartext-')
    for (const name of ['one.md', 'two.md', 'index.md']) writeFileSync(join(folder, name), 'saved')
    const oneA = join(copies, 'one-a.md')
    const oneB = join(copies, 'one-b.md')
    const two = join(copies, 'two.md')
    const orphan = join(copies, 'orphan.md')
    for (const copy of [oneA, oneB, two, orphan]) writeFileSync(copy, 'cleartext')
    trackDecryptedTemp(join(folder, 'one.md'), oneA)
    trackDecryptedTemp(join(folder, 'one.md'), oneB)
    trackDecryptedTemp(join(folder, 'two.md'), two)

    await removeMeetingFile(folder, 'one.md')

    expect(existsSync(oneA)).toBe(false)
    expect(existsSync(oneB)).toBe(false)
    expect(existsSync(two)).toBe(true)
    expect(existsSync(join(folder, 'one.md'))).toBe(false)

    await removeMeetingFile(folder, 'index.md')
    expect(existsSync(two)).toBe(true)

    trackDecryptedTemp(join(folder, 'missing.md'), orphan)
    await expect(removeMeetingFile(folder, 'missing.md')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(existsSync(orphan)).toBe(true)
  })

  it('a temp that is already gone does not fail removal of the meeting file', async () => {
    const folder = scratch('metis-meetings-')
    const copies = scratch('metis-cleartext-')
    writeFileSync(join(folder, 'one.md'), 'saved')
    const kept = join(copies, 'one.md')
    writeFileSync(kept, 'cleartext')
    trackDecryptedTemp(join(folder, 'one.md'), join(copies, 'never-written.md'))
    trackDecryptedTemp(join(folder, 'one.md'), kept)

    await expect(removeMeetingFile(folder, 'one.md')).resolves.toBeUndefined()

    expect(existsSync(kept)).toBe(false)
  })

  it('a partition change deletes every temp', async () => {
    const root = scratch('metis-cleartext-')
    const first = join(root, 'one.md')
    const second = join(root, 'two.md')
    writeFileSync(first, 'cleartext')
    writeFileSync(second, 'cleartext')
    trackDecryptedTemp(join(root, 'meetings', 'one.md'), first)
    trackDecryptedTemp(join(root, 'meetings', 'two.md'), second)

    bootPartitions()
    harness.onChange!()

    await vi.waitFor(() => {
      expect(existsSync(first)).toBe(false)
      expect(existsSync(second)).toBe(false)
    })
    expect(harness.clearHistory).toHaveBeenCalledTimes(1)
    expect(harness.resetDust).toHaveBeenCalledTimes(1)
  })

  it('a partition change still deletes the other temps when one cannot be removed', async () => {
    const root = scratch('metis-cleartext-')
    const held = heldOpen(root)
    const gone = join(root, 'gone.md')
    const other = join(root, 'other.md')
    writeFileSync(gone, 'cleartext')
    writeFileSync(other, 'cleartext')
    trackDecryptedTemp(join(root, 'one.md'), held)
    trackDecryptedTemp(join(root, 'one.md'), gone)
    trackDecryptedTemp(join(root, 'two.md'), other)

    bootPartitions()
    harness.onChange!()

    await vi.waitFor(() => {
      expect(existsSync(gone)).toBe(false)
      expect(existsSync(other)).toBe(false)
    })
    expect(existsSync(held)).toBe(true)
    expect(readFileSync(join(held, 'locked.txt'), 'utf8')).toBe('cleartext')
    expect(harness.clearHistory).toHaveBeenCalledTimes(1)
  })
})
