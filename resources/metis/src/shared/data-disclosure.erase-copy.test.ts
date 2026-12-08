import { describe, expect, it } from 'vitest'
import { DATA_DISCLOSURES } from '../test-helpers/data-disclosure'
import { DATA_STORES, type DataStoreEntry } from './data-store-inventory'

const ERASE_ROUTE = 'Erase in Settings › Meetings › Your data'

const top = (p: string): string => p.split('/')[0]

/** The inventory stores that a userData entry name belongs to (names, paths, partitionPaths top segment). */
function storesFor(entry: string): DataStoreEntry[] {
  return DATA_STORES.filter((s) =>
    [...(s.names ?? []), ...(s.paths ?? []).map(top), ...(s.partitionPaths ?? []).map(top)].includes(entry)
  )
}

describe('disclosure howToDelete matches the Erase policy in DATA_STORES', () => {
  const checked = DATA_DISCLOSURES.filter((row) => {
    if (row.userDataEntries.length === 0) return false
    const mapped = row.userDataEntries.map(storesFor)
    return mapped.every((s) => s.length > 0 && s.every((x) => x.erase === 'delete'))
  })

  it('covers the rows this change is about', () => {
    const ids = checked.map((r) => r.id)
    for (const id of ['voiceprints', 'meeting-graph', 'connected-tools', 'user-memory', 'assistants']) {
      expect(ids).toContain(id)
    }
  })

  it.each(checked.map((r) => [r.id, r.howToDelete] as const))('%s names the Erase route', (_id, howToDelete) => {
    expect(howToDelete).toContain(ERASE_ROUTE)
    expect(howToDelete.toLowerCase()).not.toContain('not yet stated')
  })

  it('states the Erase route for desktop-tasks (its browser note has no inventory store)', () => {
    const row = DATA_DISCLOSURES.find((r) => r.id === 'desktop-tasks')
    expect(row?.howToDelete).toContain(ERASE_ROUTE)
  })

  it('says the erase records are kept on purpose', () => {
    const row = DATA_DISCLOSURES.find((r) => r.id === 'data-rights-receipts')
    expect(storesFor('data-rights').every((s) => s.erase === 'retain')).toBe(true)
    expect(row?.howToDelete).toMatch(/on purpose/i)
    expect(row?.howToDelete.toLowerCase()).not.toContain('not yet stated')
  })
})
