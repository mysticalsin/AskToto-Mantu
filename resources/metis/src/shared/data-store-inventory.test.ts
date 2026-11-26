import { describe, expect, it } from 'vitest'
import { DATA_STORES, DATA_STORE_IDS, dataStoresFor, erasablePhase } from './data-store-inventory'

describe('data store inventory (G82)', () => {
  it('ids unique', () => {
    expect(new Set(DATA_STORE_IDS).size).toBe(DATA_STORES.length)
  })

  it('delete rows have a phase', () => {
    for (const entry of dataStoresFor('delete')) expect([1, 2, 3, 4, 5]).toContain(entry.phase)
    for (const entry of [...dataStoresFor('retain'), ...dataStoresFor('external')]) expect(entry.phase).toBeUndefined()
  })

  it('retain/external rows carry a reason', () => {
    for (const entry of [...dataStoresFor('retain'), ...dataStoresFor('external')]) {
      expect(entry.reason).toMatch(/^[a-z0-9-]{3,64}$/)
    }
  })

  it('exposes dataClass/location/encryptedAtRest for G83', () => {
    for (const entry of DATA_STORES) {
      expect(entry.label.length).toBeGreaterThan(2)
      expect(entry.dataClass).toBeTruthy()
      expect(entry.location).toBeTruthy()
      expect(['always', 'setting', 'never']).toContain(entry.encryptedAtRest)
      expect(entry.scope).toBeTruthy()
    }
  })

  it('every phase has at least one store and quiesce rows are outboxes', () => {
    for (const phase of [1, 2, 3, 4, 5] as const) expect(erasablePhase(phase).length).toBeGreaterThan(0)
    expect(erasablePhase(1).every((e) => e.dataClass === 'outbox')).toBe(true)
  })

  it('names what a single meeting delete does to every store that holds derived knowledge (BRAIN-S1)', () => {
    const policy = (id: string) => DATA_STORES.find((e) => e.id === id)?.onMeetingDelete
    expect(policy('brain')).toBe('retract')
    expect(policy('brain-backup')).toBe('scrub-or-delete')
    expect(policy('brain-preserved')).toBe('scrub-or-delete')
    expect(policy('wiki')).toBe('regenerate')
    expect(policy('graph')).toBe('regenerate')
    expect(policy('memory-server')).toBe('external')
    expect(policy('operator-records')).toBe('external')
    for (const e of DATA_STORES)
      if (e.dataClass === 'derived-knowledge' && e.location !== 'user-data')
        expect(e.onMeetingDelete, e.id).toBeDefined()
  })

  it('names what forgetting one person does to every store that holds knowledge derived about people (BRAIN-S4)', () => {
    const policy = (id: string) => DATA_STORES.find((e) => e.id === id)?.onPersonForget
    expect(policy('brain')).toBe('retract')
    expect(policy('brain-backup')).toBe('scrub-or-delete')
    expect(policy('brain-preserved')).toBe('scrub-or-delete')
    expect(policy('wiki')).toBe('regenerate')
    expect(policy('graph')).toBe('regenerate')
    expect(policy('memory-server')).toBe('external')
    expect(policy('operator-records')).toBe('external')
    // a new derived-knowledge store cannot be added without deciding what a person erasure does to it
    for (const e of DATA_STORES)
      if (e.dataClass === 'derived-knowledge' && e.location !== 'user-data' && e.onMeetingDelete)
        expect(e.onPersonForget, e.id).toBeDefined()
  })
})
