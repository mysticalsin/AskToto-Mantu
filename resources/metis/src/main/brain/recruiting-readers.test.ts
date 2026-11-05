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
  loadGraph: async () => ({ nodes: [], edges: [] }),
  loadPerson: async () => null,
  loadAccount: async () => null,
  loadDeal: async () => null,
  loadEntitySlugs: async () => [],
  loadMeetingExtraction: async (_s: unknown, slug: string) => m.files[slug] ?? null,
  loadMeetingExtractionSlugs: async () => m.slugs
}))
vi.mock('./deal-decisions', () => ({ readDealDecisionsReadOnly: async () => ({ v: 1, decisions: {} }) }))
vi.mock('./corrections', () => ({
  readAliasMap: () => new Map(),
  resolveEntitySlug: (_m: unknown, _k: string, n: string) => n
}))
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: () => '/m' }))

import { readBrainDashboard } from './dashboard-read'
import { readRecruiting } from './recruiting-store'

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

  it('the recruiting reader sees only finished, unexpired recruiting meetings', async () => {
    const r = await readRecruiting(s, new Date('2026-10-20T00:00:00Z'))
    expect(r.candidates.map((c) => c.name)).toEqual(['Sam'])
    expect(r.candidates[0].interviews.map((i) => i.file)).toEqual(['iv.md'])
    expect(r.meetings).toBe(1)
    expect(r.expired).toBe(1)
    expect(JSON.stringify(r)).not.toContain('deal.md')
  })
})
