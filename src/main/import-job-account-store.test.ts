import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

vi.mock('electron')

import { AccountImportJobStore } from './import-job-account-store'
import type { ImportJob } from './import-job-types'
import { configureMemoryPartitions, resetMemoryAccessForTests } from './memory-partition/memory-access'
import type { MemoryAccess, MemoryPartitions } from './memory-partition/memory-partitions'

const FIRST: MemoryAccess = { status: 'ok', partitionId: 'legacy', relRoot: '.brain', legacy: true }
const otherId = 'b'.repeat(24)
const SECOND: MemoryAccess = { status: 'ok', partitionId: otherId, relRoot: `.brain-p-${otherId}`, legacy: false }

let open: MemoryAccess

const job: ImportJob = {
  jobId: 'a'.repeat(32),
  sourcePath: '/recordings/review.wav',
  sourceName: 'review.wav',
  sourceSizeBytes: 1,
  sourceMtimeMs: 1,
  title: 'review',
  state: 'queued',
  cursor: 0,
  totalChunks: 0,
  lines: [],
  createdAt: 1,
  updatedAt: 1
}

describe('import checkpoints stay with their account', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-import-accounts-'))
    open = FIRST
    configureMemoryPartitions({
      access: () => open,
      activate: async () => open,
      verifiedScope: () => null,
      onChange: () => () => undefined
    } as MemoryPartitions)
  })

  afterEach(() => {
    resetMemoryAccessForTests()
    rmSync(root, { recursive: true, force: true })
  })

  it('another account neither lists nor resumes it, and the first account finds it again', async () => {
    const store = new AccountImportJobStore(() => ({ encryptTranscripts: false }) as Settings, join(root, 'jobs'))
    await store.save(job)
    open = SECOND
    await expect(store.list()).resolves.toEqual([])
    await expect(store.loadHeld(job.jobId, true)).resolves.toBeUndefined()
    open = FIRST
    await expect(store.list()).resolves.toHaveLength(1)
  })
})
