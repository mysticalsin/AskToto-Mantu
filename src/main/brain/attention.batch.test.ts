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
    useStorageForTests()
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
        AccountEntitySchema.parse({
          id: `account-${i}`,
          name: `Account ${i}`,
          sector: 'technology',
          ...(i === 0
            ? {
                sector_provenance: {
                  value: 'technology',
                  source_file: 'm1.md',
                  date: '2026-06-01',
                  confidence: 'AMBIGUOUS',
                  state: 'extracted',
                  superseded: []
                }
              }
            : {})
        })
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

    const batches: number[] = []
    useStorageForTests({
      detector: {
        classify: async (files) => {
          batches.push(files.length)
          return new Map(files.map((file): [string, ContentPresence] => [file.path, 'local']))
        }
      }
    })

    const coldItems = await computeAttention(s)
    expect(coldItems).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'ambiguous', entityKind: 'account', id: 'account-0' })])
    )
    // Cold pass classifies all 12 entities in a single batched classify call instead of 12 per-entity calls.
    expect(Math.max(...batches)).toBeGreaterThanOrEqual(12)

    batches.length = 0
    const warmItems = await computeAttention(s)
    expect(warmItems).toEqual(coldItems)
    // Warm pass hits jsonCache: one batched classify for all entities + at most one for index.json.
    expect(batches.length).toBeLessThanOrEqual(2)
  })
})
