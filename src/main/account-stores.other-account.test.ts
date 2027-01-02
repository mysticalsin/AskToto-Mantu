/** Erasing one account's data leaves what another account of this computer still has waiting. */
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveMeetingJournalId } from './features/meetings/live-meeting-journal'
import { configureMemoryPartitions } from './memory-partition/memory-access'
import type { MemoryPartitions } from './memory-partition/memory-partitions'
import { createProductionErasers, eraseDeleteAllResidue, type ErasureHost } from './features/data-rights/erasers'

vi.mock('electron')

const FIRST = 'synthetic-owner-first'
const SECOND = 'synthetic-owner-second'
const SECOND_ID = 'b'.repeat(24)
const roots: string[] = []

afterEach(() => {
  configureMemoryPartitions(null)
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

function signIn(ownerKey: string, legacy: boolean): void {
  const partitionId = legacy ? 'legacy' : SECOND_ID
  configureMemoryPartitions({
    access: () => ({ status: 'ok', partitionId, relRoot: '.brain', legacy }),
    verifiedScope: () => ({ tenantKey: 'synthetic-tenant', ownerKey })
  } as unknown as MemoryPartitions)
}

const put = (path: string, body: string | Buffer = 'synthetic'): string => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, body)
  return path
}

/** One waiting item of each kind for each of the two accounts. */
function bothAccounts() {
  const user = join(realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-two-'))), 'userData')
  roots.push(join(user, '..'))
  const salt = randomBytes(32)
  put(join(user, 'meeting-audio', '.salt'), salt)
  const audio = (startedAt: number, ownerKey: string): string => {
    const owner = createHmac('sha256', salt).update(ownerKey).digest('hex').slice(0, 32)
    put(join(user, 'meeting-audio', String(startedAt), 'manifest.json'), JSON.stringify({ owner }))
    return join(user, 'meeting-audio', String(startedAt))
  }
  const journal = (startedAt: number, ownerKey: string): string => {
    const dir = join(user, 'meeting-journal', liveMeetingJournalId(startedAt, ownerKey))
    put(join(dir, 'meeting.v1'), JSON.stringify({ v: 1, startedAt }))
    return dir
  }
  const record = (id: string, savedBasename?: string) => ({
    receiptId: id,
    ownerKey: '1:1',
    authGeneration: 1,
    meetingStartedAt: 1,
    payloadSha256: 'a'.repeat(64),
    revision: 0,
    stages: {
      draftSealed: false,
      savedWritten: true,
      brainIngestQueued: false,
      draftsUnlinked: false,
      receiptsDeleted: false
    },
    completed: [],
    savedBasename,
    folderIdSha256: 'c'.repeat(64),
    updatedAt: 1
  })
  const receipts = put(
    join(user, 'transcript-receipts', 'receipts.v1.json'),
    JSON.stringify({
      schema: 'metis.save-receipts.v1',
      records: [
        record('first', '2026-10-21_150000-a.md'),
        record('second', `2026-10-21_160000-b~u-${SECOND_ID}.md`),
        // No file name: nothing says whose it is, and no save can be resumed from it.
        record('nameless')
      ]
    })
  )
  return {
    user,
    receipts,
    first: {
      audio: audio(1000, FIRST),
      journal: journal(1000, FIRST),
      voice: put(join(user, 'voiceprints.bin'))
    },
    second: {
      audio: audio(2000, SECOND),
      journal: journal(2000, SECOND),
      voice: put(join(user, `voiceprints~u-${SECOND_ID}.bin`))
    }
  }
}

const receiptIds = (file: string): string[] =>
  (JSON.parse(readFileSync(file, 'utf8')) as { records: { receiptId: string }[] }).records.map((r) => r.receiptId)

const hostFor = (user: string, partitionId: string): ErasureHost =>
  ({
    userData: () => user,
    partitionId: () => partitionId,
    brainRoot: () => join(user, '..', 'meetings', '.brain')
  }) as unknown as ErasureHost

const ACCOUNTS = [
  { name: 'first', key: FIRST, legacy: true, mine: 'first', theirs: 'second' },
  { name: 'second', key: SECOND, legacy: false, mine: 'second', theirs: 'first' }
] as const

describe.each(ACCOUNTS)('the $name account erases its data', (account) => {
  it.each(['delete all', 'erase my data'] as const)('by %s, and only its own', async (flow) => {
    const all = bothAccounts()
    signIn(account.key, account.legacy)
    const host = hostFor(all.user, account.legacy ? 'legacy' : SECOND_ID)
    if (flow === 'delete all') {
      expect(await eraseDeleteAllResidue(host)).toEqual({ ok: true, failed: [] })
    } else {
      const erasers = createProductionErasers(host)
      for (const id of ['meeting-audio', 'meeting-journal', 'save-receipts', 'voiceprints'] as const) {
        expect((await erasers[id]?.erase())?.outcome).toBe('erased')
        expect(await erasers[id]?.present?.()).toBe(false)
      }
    }
    for (const path of Object.values(all[account.mine])) expect(existsSync(path)).toBe(false)
    for (const path of Object.values(all[account.theirs])) expect(existsSync(path)).toBe(true)
    expect(receiptIds(all.receipts)).toEqual([account.theirs])
  })
})

describe.each(ACCOUNTS)('the attachment names the $name account has waiting', (account) => {
  it('go with its own erasure only', async () => {
    const all = bothAccounts()
    const firstList = put(join(all.user, 'conversations', 'ask-attachment-names.json'), '{}')
    const secondList = put(join(all.user, 'conversations', `ask-attachment-names~u-${SECOND_ID}.json`), '{}')
    signIn(account.key, account.legacy)
    await eraseDeleteAllResidue(hostFor(all.user, account.legacy ? 'legacy' : SECOND_ID))
    expect(existsSync(firstList)).toBe(!account.legacy)
    expect(existsSync(secondList)).toBe(account.legacy)
  })
})
