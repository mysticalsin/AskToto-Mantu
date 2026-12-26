import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountEntitySchema, DealEntitySchema, PersonEntitySchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import type { ContentPresence } from '../infra/storage/dataless'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { computeAttention } from './attention'
import { writeAccount, writeDeal, writePerson } from './store'

vi.mock('electron')

describe('computeAttention batched entity loading', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'metis-attention-batch-'))
    s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('classifies all people, accounts, and deals in one batch instead of one call per entity', async () => {
    for (let i = 0; i < 4; i++) {
      await writePerson(
        s,
        `person-${i}`,
        PersonEntitySchema.parse({ id: `person-${i}`, name: `Person ${i}`, role: 'Lead', account: `Account ${i}` })
      )
      await writeAccount(
        s,
        `account-${i}`,
        AccountEntitySchema.parse({ id: `account-${i}`, name: `Account ${i}`, sector: 'technology' })
      )
      await writeDeal(
        s,
        `deal-${i}`,
        DealEntitySchema.parse({
          id: `deal-${i}`,
          name: `Deal ${i}`,
          account: `Account ${i}`,
          stage: 'proposal',
          outcome: 'open'
        })
      )
    }

    let classifyCalls = 0
    useStorageForTests({
      detector: {
        classify: async (files) => {
          classifyCalls += 1
          return new Map(files.map((file): [string, ContentPresence] => [file.path, 'local']))
        }
      }
    })

    const items = await computeAttention(s)
    expect(items).toEqual([])
    // One batched classify for all entities + at most one for index.json (not 12+ per-entity spawns).
    expect(classifyCalls).toBeLessThanOrEqual(2)
  })
})
