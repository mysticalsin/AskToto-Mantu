import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainIndex, MeetingExtraction } from '@shared/brain'
import type { Settings } from '@shared/ipc'

const m = vi.hoisted(() => ({
  slugs: [] as string[],
  files: {} as Record<string, unknown>,
  ingested: {} as BrainIndex['ingested']
}))
vi.mock('./store', () => ({
  loadIndexForStatus: async () => ({ ingested: m.ingested, revision: 1, warnings: [] }),
  usableIndexAsync: async () => ({ index: { ingested: m.ingested } }),
  loadGraph: async () => ({ nodes: [], edges: [] }),
  // Answers nothing, so the dashboard asks the single loaders below.
  loadJsonBatch: async (_s: unknown, rels: readonly string[]) => rels.map(() => null),
  loadPerson: async () => null,
  loadAccount: async () => null,
  loadDeal: async () => null,
  loadEntitySlugs: async () => [],
  loadMeetingExtraction: async (_s: unknown, slug: string) => m.files[slug] ?? null,
  loadMeetingExtractionSlugs: async () => m.slugs
}))
vi.mock('./deal-decisions', () => ({ readDealDecisionsReadOnly: async () => ({ v: 1, decisions: {} }) }))
vi.mock('./alias-map-load', () => ({ loadAliasMap: async () => new Map() }))
vi.mock('./corrections', () => ({
  readAliasMap: () => new Map(),
  resolveEntitySlug: (_map: unknown, _kind: string, name: string) => name
}))
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: () => '/m' }))

import { readBrainDashboard } from './dashboard-read'

const s = {} as Settings
const ok = { at: 1, ok: true as const, attempts: 0 }
const sales = {
  source_file: 'deal.md',
  date: '2026-10-01',
  call_type: { category: 'sales', source: 'mode', confidence: 0.9 }
}
const recruiting = {
  source_file: 'iv.md',
  date: '2026-10-02',
  call_type: { category: 'recruiting', subtype: 'screening', source: 'mode', confidence: 0.9 },
  retain_until: '2099-01-01',
  recruiting: {
    candidate: 'Sam',
    role: 'Engineer',
    evidence: [{ kind: 'skill', statement: 'Go', competency: 'go', quote: 'I write Go' }],
    questions: []
  }
}
const expired = { ...recruiting, source_file: 'old.md', retain_until: '2020-01-01' }

const filesOf = (dashboard: Awaited<ReturnType<typeof readBrainDashboard>>): string[] =>
  dashboard.meetings.map((meeting) => (meeting as MeetingExtraction).source_file)

beforeEach(() => {
  m.slugs = ['deal', 'iv', 'old', 'pending']
  m.files = { deal: sales, iv: recruiting, old: expired, pending: { ...recruiting, source_file: 'pending.md' } }
  m.ingested = { 'deal.md': ok, 'iv.md': ok, 'old.md': ok, 'pending.md': { at: 1, ok: false, attempts: 1 } }
})

describe('readers of stored extractions', () => {
  it('the dashboard (Deals, Coaching, Briefing, Accounts) never receives a recruiting meeting', async () => {
    const d = await readBrainDashboard(s)
    expect(d.meetings.map((x) => (x as MeetingExtraction).source_file)).toEqual(['deal.md'])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('returns no meetings when the only extraction is recruiting', async () => {
    m.slugs = ['iv']
    m.files = { iv: recruiting }
    m.ingested = { 'iv.md': ok }
    const d = await readBrainDashboard(s)
    expect(d.meetings).toEqual([])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('drops a recruiting extraction whose file name looks like a sales note', async () => {
    m.slugs = ['deal']
    m.files = { deal: { ...recruiting, source_file: 'deal.md' } }
    m.ingested = { 'deal.md': ok }
    const d = await readBrainDashboard(s)
    expect(d.meetings).toEqual([])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('keeps a meeting with no call type and still drops the recruiting one', async () => {
    const note = { source_file: 'note.md', date: '2026-10-03' }
    m.slugs = ['note', 'iv']
    m.files = { note, iv: recruiting }
    m.ingested = { 'note.md': ok, 'iv.md': ok }
    const d = await readBrainDashboard(s)
    expect(filesOf(d)).toEqual(['note.md'])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('keeps the sales meetings on either side of a recruiting extraction', async () => {
    const later = { ...sales, source_file: 'later.md', date: '2026-10-04' }
    m.slugs = ['deal', 'iv', 'later']
    m.files = { deal: sales, iv: recruiting, later }
    m.ingested = { 'deal.md': ok, 'iv.md': ok, 'later.md': ok }
    const d = await readBrainDashboard(s)
    expect(filesOf(d)).toEqual(['deal.md', 'later.md'])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('drops a recruiting extraction stored with a Windows path', async () => {
    const win = { ...recruiting, source_file: 'C:\\Meetings\\iv.md' }
    m.slugs = ['iv']
    m.files = { iv: win }
    m.ingested = { 'C:\\Meetings\\iv.md': ok }
    const d = await readBrainDashboard(s)
    expect(d.meetings).toEqual([])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('drops an expired recruiting extraction that was ingested successfully', async () => {
    m.slugs = ['old']
    m.files = { old: expired }
    m.ingested = { 'old.md': ok }
    const d = await readBrainDashboard(s)
    expect(d.meetings).toEqual([])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('skips a null extraction and still hides the recruiting meeting', async () => {
    m.slugs = ['missing', 'iv']
    m.files = { iv: recruiting }
    m.ingested = { 'iv.md': ok }
    const d = await readBrainDashboard(s)
    expect(d.meetings).toEqual([])
    expect(JSON.stringify(d)).not.toContain('I write Go')
  })

  it('hides the recruiting meeting again on a second read', async () => {
    expect(filesOf(await readBrainDashboard(s))).toEqual(['deal.md'])
    const second = await readBrainDashboard(s)
    expect(filesOf(second)).toEqual(['deal.md'])
    expect(JSON.stringify(second)).not.toContain('I write Go')
  })

  it('drops a recruiting extraction that has no evidence and no retain date', async () => {
    const bare = { source_file: 'bare.md', date: '2026-10-05', call_type: { category: 'recruiting' } }
    m.slugs = ['bare', 'deal']
    m.files = { bare, deal: sales }
    m.ingested = { 'bare.md': ok, 'deal.md': ok }
    const d = await readBrainDashboard(s)
    expect(filesOf(d)).toEqual(['deal.md'])
  })
})
