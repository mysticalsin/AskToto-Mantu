import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DealDecision } from '@shared/brain-decision'
import type { Settings } from '@shared/ipc'

const m = vi.hoisted(() => ({
  decisions: {} as Record<string, unknown>,
  unreadable: false,
  aliases: new Map<string, { kind: 'deal'; id: string; displayName: string }>()
}))
vi.mock('./store', () => ({
  loadIndexForStatus: async () => ({ ingested: {}, revision: 1, warnings: [] }),
  usableIndexAsync: async () => ({ index: { ingested: {} } }),
  loadGraph: async () => ({ nodes: [], edges: [] }),
  // Answers nothing, so the dashboard asks the single loaders below.
  loadJsonBatch: async (_s: unknown, rels: readonly string[]) => rels.map(() => null),
  loadPerson: async () => null,
  loadAccount: async () => null,
  loadDeal: async (_s: unknown, slug: string) => ({ id: slug, name: 'Acme Core', meetings: [] }),
  loadEntitySlugs: async (_s: unknown, kind: string) => (kind === 'deal' ? ['acme-core'] : []),
  loadMeetingExtraction: async () => null,
  loadMeetingExtractionSlugs: async () => []
}))
vi.mock('./alias-map-load', () => ({ loadAliasMap: async () => m.aliases }))
vi.mock('./corrections', () => ({
  readAliasMap: () => m.aliases,
  resolveEntitySlug: (map: typeof m.aliases, _kind: string, name: string) => map.get(name)?.id ?? name
}))
vi.mock('./deal-decisions', () => ({
  readDealDecisionsReadOnly: async () => {
    if (m.unreadable) throw new Error('Deal decisions are not readable on this device yet.')
    return { v: 1, decisions: m.decisions }
  }
}))
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: () => '/m' }))

import { readBrainDashboard } from './dashboard-read'

const s = {} as Settings
const decision: DealDecision = {
  result: 'lost',
  decided_on: '2026-10-20',
  reason_category: 'price',
  reason: 'Priced out by a competitor',
  evidence: ['m1.md'],
  at: '2026-10-20T10:00:00.000Z'
}

beforeEach(() => {
  m.decisions = { 'acme-core': decision }
  m.unreadable = false
  m.aliases = new Map()
})

describe('readBrainDashboard decisions', () => {
  it('returns the sidecar decisions keyed by deal slug', async () => {
    const d = await readBrainDashboard(s)
    expect(d.decisions).toEqual({ 'acme-core': decision })
    expect(d.decisionsUnavailable).toBe(false)
  })

  it('returns an empty record and no flag when there are no decisions', async () => {
    m.decisions = {}
    const d = await readBrainDashboard(s)
    expect(d.decisions).toEqual({})
    expect(d.decisionsUnavailable).toBe(false)
  })

  it('does not fail the dashboard when the sidecar is unreadable on this device', async () => {
    m.unreadable = true
    const d = await readBrainDashboard(s)
    expect(d.decisions).toEqual({})
    expect(d.decisionsUnavailable).toBe(true)
    expect(d.deals).toHaveLength(1)
  })

  it('re-keys a decision recorded under a merged-away deal slug to the live deal', async () => {
    m.aliases = new Map([['acme-old', { kind: 'deal', id: 'acme-core', displayName: 'Acme Core' }]])
    m.decisions = { 'acme-old': decision }
    expect((await readBrainDashboard(s)).decisions).toEqual({ 'acme-core': decision })
  })

  it('drops a decision whose deal no longer exists', async () => {
    m.decisions = { 'acme-core': decision, 'ghost-deal': decision }
    expect((await readBrainDashboard(s)).decisions).toEqual({ 'acme-core': decision })
  })

  it('keeps the later decision when two keys resolve to the same live deal', async () => {
    m.aliases = new Map([['acme-old', { kind: 'deal', id: 'acme-core', displayName: 'Acme Core' }]])
    const later = { ...decision, reason: 'Later', at: '2026-10-25T10:00:00.000Z' }
    m.decisions = { 'acme-core': decision, 'acme-old': later }
    expect((await readBrainDashboard(s)).decisions).toEqual({ 'acme-core': later })
    m.decisions = { 'acme-old': decision, 'acme-core': later }
    expect((await readBrainDashboard(s)).decisions).toEqual({ 'acme-core': later })
  })
})
