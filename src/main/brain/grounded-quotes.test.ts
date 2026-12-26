/**
 * Evidence the transcript does not contain is never kept as a quote; the value itself stays. Signal, feedback and
 * promise quotes are already held to this by the retention filter; these three are not items it can drop.
 * Invented text only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MeetingExtractionSchema } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { mergeExtraction } from './merge-extraction'
import { readDeal } from './store'
import { slugify } from './entity-values'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

const INVENTED = 'we will sign with you on Friday without fail'

describe('quotes must come from the transcript', () => {
  let folder = ''
  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'metis-quotes-'))
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('keeps the band and the figures but not their invented quotes', async () => {
    const s = { meetingsFolder: folder } as Settings
    const x = MeetingExtractionSchema.parse({
      account: { name: 'Northwind', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
      deal: {
        name: 'Renewal',
        stage: 'proposal',
        velocity: { signal: 'no-hard-date-found', evidence: '' },
        win_likelihood_band: 'good',
        band_evidence: INVENTED,
        amount: { value: 900, currency: 'EUR', quote: INVENTED },
        close_date: { value: '2026-09-30', quote: INVENTED }
      }
    })
    await mergeExtraction(
      s,
      x,
      { file: 'a.md', date: '2026-01-01', title: 't' },
      undefined,
      'Them: we meet again soon.'
    )
    const deal = readDeal(s, slugify('Renewal'))!
    expect(deal.win_likelihood_band).toBe('good')
    expect(deal.band_evidence).toBe('')
    expect(deal.amount?.value).toEqual({ value: 900, currency: 'EUR' })
    expect(deal.amount?.quote || '').toBe('')
    expect(deal.close_date?.value).toBe('2026-09-30')
    expect(deal.close_date?.quote || '').toBe('')
  })
})
