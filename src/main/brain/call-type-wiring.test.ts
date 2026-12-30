import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainIndex, MeetingExtraction } from '@shared/brain'
import type { Settings } from '@shared/ipc'

const m = vi.hoisted(() => ({
  audit: vi.fn(),
  order: [] as string[],
  callOff: vi.fn(async (_s: unknown, _f: string): Promise<boolean> => false),
  setLabel: vi.fn(
    async (_s: unknown, _f: string, _l: string): Promise<{ ok: boolean; error?: string }> => ({ ok: true })
  ),
  retract: vi.fn(async (_s: unknown, _f: string, _o?: unknown) => ({ complete: true, counts: {}, warningNeedles: [] })),
  index: { ingested: {} as BrainIndex['ingested'], revision: 0 } as Pick<BrainIndex, 'ingested' | 'revision'>,
  extractions: {} as Record<string, MeetingExtraction>,
  removed: [] as string[],
  noteFromFiles: vi.fn(async (_s: unknown, _files: readonly string[]): Promise<void> => undefined)
}))
vi.mock('electron')
vi.mock('../logger', () => ({ auditLog: m.audit, mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock('../features/meetings/call-type-label', () => ({ setMeetingCallType: m.setLabel }))
vi.mock('./retract-meeting', () => ({ retractMeeting: m.retract, callOffConfidentialRetraction: m.callOff }))
vi.mock('../transcripts', () => ({
  resolveMeetingsFolder: () => '/meetings',
  readSavedFile: (p: string) => (p.endsWith('needs.md') ? '---\ntitle: "Intro call"\ndate: 2026-10-02\n---\n' : '')
}))
vi.mock('./inputs', () => ({ extractionSlug: (k: string) => k.replace(/\.md$/, '') }))
vi.mock('./agenda-memory', () => ({ noteFromFiles: m.noteFromFiles }))
vi.mock('./store', () => ({
  readIndexAsync: async () => m.index,
  listMeetingExtractions: () => Object.keys(m.extractions),
  readMeetingExtraction: (_s: unknown, slug: string) => m.extractions[slug] ?? null,
  removeMeetingExtraction: (_s: unknown, slug: string) => {
    m.removed.push(slug)
    m.order.push('forget')
    delete m.extractions[slug]
    return { gone: true }
  }
}))

import { listCallTypes, reclassifyFile, reingestAfterUnflag, retractAllRecruiting } from './call-type-wiring'

const s = {} as Settings
const FILE = '2026-10-01_1000-call.md'
function port(provider = true) {
  return {
    updateIndex: vi.fn(async (_s: Settings, mutate: (i: BrainIndex) => void) => {
      m.order.push('index')
      mutate(m.index as BrainIndex)
    }),
    enqueueIngest: vi.fn(async () => void m.order.push('reingest')),
    hasUsableProvider: vi.fn(() => provider)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  m.order = []
  m.removed = []
  m.index = { ingested: {}, revision: 0 }
  m.extractions = {}
  m.setLabel.mockImplementation(async () => {
    m.order.push('label')
    return { ok: true }
  })
  m.retract.mockImplementation(async () => {
    m.order.push('retract')
    return { complete: true, counts: {}, warningNeedles: [] }
  })
})

describe('reclassifyFile (end to end with mocks)', () => {
  it('labels, retracts, forgets the extraction and ledger row, then re-ingests with force, in that order', async () => {
    m.index.ingested[FILE] = {
      at: 1,
      ok: true,
      attempts: 0,
      callType: { category: 'sales', source: 'calendar', confidence: 0.8 }
    }
    const p = port()
    const r = await reclassifyFile(s, FILE, 'recruiting/screening', p)
    expect(r).toEqual({ ok: true, changed: true })
    expect(m.order).toEqual(['label', 'retract', 'forget', 'index', 'reingest'])
    expect(m.setLabel).toHaveBeenCalledWith(s, FILE, 'recruiting/screening')
    expect(m.retract).toHaveBeenCalledWith(s, FILE, { reason: 'reclassify' })
    expect(m.index.ingested[FILE]).toBeUndefined()
    expect(p.enqueueIngest).toHaveBeenCalledWith(join('/meetings', FILE), { force: true, reingest: true })
    expect(m.audit).toHaveBeenCalledWith(
      'brain.reclassified',
      expect.objectContaining({ outcome: 'rerouted', from: 'sales', to: 'recruiting', source: 'user' })
    )
  })

  it('the audit event holds no file name, title or content', async () => {
    await reclassifyFile(s, FILE, 'personal', port())
    const detail = JSON.stringify(m.audit.mock.calls)
    expect(detail).not.toContain('call.md')
    expect(detail).toContain('2026-10-01_1000')
  })

  it('does nothing when the type is already set', async () => {
    m.index.ingested[FILE] = {
      at: 1,
      ok: true,
      attempts: 0,
      callType: { category: 'sales', subtype: 'demo', source: 'user', confidence: 1 }
    }
    const p = port()
    expect(await reclassifyFile(s, FILE, 'sales/demo', p)).toEqual({ ok: true, changed: false })
    expect(m.setLabel).not.toHaveBeenCalled()
    expect(p.enqueueIngest).not.toHaveBeenCalled()
  })

  it('rejects an invalid type or a path-like file before any write', async () => {
    const p = port()
    expect(await reclassifyFile(s, FILE, 'unknown', p)).toMatchObject({ ok: false })
    expect(await reclassifyFile(s, '../../etc/passwd', 'sales', p)).toMatchObject({ ok: false })
    expect(m.setLabel).not.toHaveBeenCalled()
  })

  it('a failed label write retracts nothing', async () => {
    m.setLabel.mockResolvedValueOnce({ ok: false, error: 'Could not save' })
    const p = port()
    expect(await reclassifyFile(s, FILE, 'sales', p)).toEqual({ ok: false, error: 'Could not save the call type.' })
    expect(m.retract).not.toHaveBeenCalled()
    expect(p.enqueueIngest).not.toHaveBeenCalled()
  })

  it('a failed re-ingest keeps the label, reports the catch-up, and audits the reason code only', async () => {
    const p = port()
    p.enqueueIngest.mockRejectedValueOnce(new Error('queue closed'))
    const r = await reclassifyFile(s, FILE, 'delivery/status', p)
    expect(r).toMatchObject({ ok: false })
    expect(m.audit).toHaveBeenCalledWith('brain.reclassified', expect.objectContaining({ outcome: 'reingest-failed' }))
    expect(m.setLabel).toHaveBeenCalled()
  })

  it('says the re-extraction is deferred when no provider is usable', async () => {
    expect(await reclassifyFile(s, FILE, 'sales', port(false))).toEqual({ ok: true, changed: true, deferred: true })
  })
})

describe('listCallTypes', () => {
  it('lists typed and unclassified meetings, with a title and date only for the unclassified', async () => {
    m.index.ingested['typed.md'] = {
      at: 1,
      ok: true,
      attempts: 0,
      callType: { category: 'sales', subtype: 'demo', source: 'mode', confidence: 0.9 }
    }
    m.index.ingested['needs.md'] = { at: 1, ok: true, attempts: 0, skipped: 'unclassified', needsClassification: true }
    m.index.ingested['plain.md'] = { at: 1, ok: true, attempts: 0 }
    const out = await listCallTypes(s)
    expect(out['typed.md']).toEqual({ category: 'sales', subtype: 'demo', source: 'mode' })
    expect(out['needs.md']).toEqual({
      category: 'unknown',
      source: 'model',
      needsClassification: true,
      title: 'Intro call',
      date: '2026-10-02'
    })
    expect(out['plain.md']).toBeUndefined()
  })
})

describe('confidential unflag and recruiting policy', () => {
  it('re-ingests a meeting that was skipped as confidential, and only that', async () => {
    m.index.ingested[FILE] = { at: 1, ok: true, attempts: 0, skipped: 'confidential' }
    m.index.ingested['other.md'] = { at: 1, ok: true, attempts: 0 }
    m.extractions.other = {} as MeetingExtraction
    const p = port()
    expect(await reingestAfterUnflag(s, FILE, p)).toBe(true)
    expect(m.callOff).toHaveBeenCalledWith(s, FILE, p.updateIndex)
    expect(p.enqueueIngest).toHaveBeenCalledWith(join('/meetings', FILE), { force: true, reingest: true })
    expect(await reingestAfterUnflag(s, 'other.md', p)).toBe(false)
    expect(await reingestAfterUnflag(s, '../x.md', p)).toBe(false)
    expect(p.enqueueIngest).toHaveBeenCalledTimes(1)
    // Without a provider nothing reads the meeting again, so its calendar event does not wait for that.
    expect(m.noteFromFiles.mock.calls.map(([, files]) => files)).toEqual([[FILE], ['other.md'], ['x.md']])
  })

  it('re-ingests a meeting whose stored extraction the flag removed', async () => {
    m.index.ingested[FILE] = { at: 1, ok: true, attempts: 0 }
    expect(await reingestAfterUnflag(s, FILE, port())).toBe(true)
  })

  it('reads the meeting again when a removal had begun, though its row and extraction look fine', async () => {
    m.index.ingested[FILE] = { at: 1, ok: true, attempts: 0 }
    m.extractions[FILE.replace('.md', '')] = {} as MeetingExtraction
    m.callOff.mockResolvedValueOnce(true)
    const p = port()

    expect(await reingestAfterUnflag(s, FILE, p)).toBe(true)

    expect(p.enqueueIngest).toHaveBeenCalledWith(join('/meetings', FILE), { force: true, reingest: true })
  })

  it('retracts every recruiting extraction with S1 and leaves the others', async () => {
    const rec = {
      call_type: { category: 'recruiting', source: 'mode', confidence: 0.9 },
      source_file: 'iv.md'
    } as MeetingExtraction
    const sales = {
      call_type: { category: 'sales', source: 'mode', confidence: 0.9 },
      source_file: 'deal.md'
    } as MeetingExtraction
    m.extractions = { iv: rec, deal: sales }
    m.index.ingested['iv.md'] = { at: 1, ok: true, attempts: 0 }
    m.index.ingested['deal.md'] = { at: 1, ok: true, attempts: 0 }
    expect(await retractAllRecruiting(s, port())).toBe(1)
    expect(m.retract).toHaveBeenCalledTimes(1)
    expect(m.retract).toHaveBeenCalledWith(s, 'iv.md', { reason: 'policy' })
    expect(m.removed).toEqual(['iv'])
    expect(m.index.ingested['iv.md']).toMatchObject({ ok: true, skipped: 'employment_excluded' })
    expect(m.index.ingested['deal.md']).toEqual({ at: 1, ok: true, attempts: 0 })
    expect(m.audit).toHaveBeenCalledWith('brain.recruiting_retracted', { count: 1, reason: 'policy' })
  })

  it('retracts a shared-folder interview under its own key, not as the own meeting of that file name', async () => {
    const shared = 'team/Robin/iv.md'
    m.extractions = {
      iv: {
        call_type: { category: 'recruiting', source: 'mode', confidence: 0.9 },
        source_file: shared
      } as MeetingExtraction
    }
    m.index.ingested['iv.md'] = { at: 1, ok: true, attempts: 0 }

    expect(await retractAllRecruiting(s, port())).toBe(1)

    expect(m.retract).toHaveBeenCalledWith(s, shared, { reason: 'policy' })
    expect(m.index.ingested[shared]).toMatchObject({ skipped: 'employment_excluded' })
    expect(m.index.ingested['iv.md']).toEqual({ at: 1, ok: true, attempts: 0 })
  })
})
