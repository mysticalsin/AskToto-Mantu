import { describe, expect, it } from 'vitest'
import { DATA_STORES } from './data-store-inventory'

describe('dictation history is a registered data store', () => {
  const row = DATA_STORES.find((entry) => entry.id === 'dictation-memory')

  it('the dictation memory row names the history file, so the eraser removes and probes it', () => {
    expect(row?.partitionPaths).toContain('dictation-memory/history/{pid}.dh1')
    expect(row?.partitionPaths).toContain('dictation-memory/dictionary/{pid}.dd1')
  })

  it('stays encrypted, owner scoped and exportable, and its label says history', () => {
    expect(row).toMatchObject({ encryptedAtRest: 'always', scope: 'owner-partition', exportable: true })
    expect(row?.label).toMatch(/history/i)
  })
})
