import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema, type BrainIndex } from '@shared/brain'
import type { Settings } from '@shared/ipc'

const audit = vi.hoisted(() => vi.fn())
vi.mock('../logger', () => ({
  auditLog: audit,
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
// No erased people here; forget-suppress.test.ts covers the suppression list (and its disk read) itself.
vi.mock('./forget-suppress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./forget-suppress')>()),
  suppressForgotten: (_s: unknown, extraction: unknown) => ({ extraction, changed: 0 })
}))

import { reclassifyMeeting } from './call-type-reclassify'
import {
  classifyMeetingDeterministic,
  okLedgerRecord,
  policySkipMarker,
  setOwnDomainsProvider,
  readBrainRetentionPolicy,
  recordRetentionSkip,
  retainExtraction,
  retentionGate,
  setAdminBrainRetentionPolicy,
  setEmploymentExcludedHandler
} from './retention-stage'

const s = {} as Settings
const fm = (fields: Record<string, string>, body = '') =>
  `---\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n\n${body}`

const SALES_BODY =
  'Claire: Our renewal is planned for Q3.\nClaire: My daughter has cancer, so I am out.\nYou: I will send the deck.'
const quote = (q: string) => ({ quote: q, confidence: 'EXTRACTED' as const })

function extraction(extra: Record<string, unknown> = {}) {
  return MeetingExtractionSchema.parse({
    people: [{ name: 'Claire', role: 'CIO', org: 'Acme', confidence: 'EXTRACTED' }],
    account: { name: 'Acme', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
    signals: [
      { kind: 'positive', statement: 'Renewal in Q3', ...quote('Our renewal is planned for Q3') },
      { kind: 'neutral', statement: 'Out for family illness', ...quote('My daughter has cancer, so I am out') }
    ],
    commitments: [{ text: 'Send the deck', by: 'you', due_hint: '', ...quote('I will send the deck') }],
    ...extra
  })
}

beforeEach(() => {
  audit.mockClear()
  setAdminBrainRetentionPolicy(undefined)
})

describe('retentionGate (nothing is extracted)', () => {
  it('skips confidential meetings, whatever their mode', () => {
    const skip = retentionGate(s, fm({ mode: '"sales"', confidential: 'true' }, SALES_BODY))
    expect(skip?.retention_skipped).toBe('confidential')
  })

  it('lets a normal sales meeting through to extraction', () => {
    expect(retentionGate(s, fm({ mode: '"sales"' }, SALES_BODY))).toBeNull()
  })

  it('lets interviews through by default, skips them when an admin excludes recruiting', () => {
    const md = fm({ mode: '"interview"' }, 'Candidate: hello')
    expect(retentionGate(s, md)).toBeNull()
    setAdminBrainRetentionPolicy({ employment: 'exclude' })
    expect(readBrainRetentionPolicy(s).employment).toBe('exclude')
    expect(retentionGate(s, md)?.retention_skipped).toBe('employment_excluded')
  })

  it('skips an explicitly personal meeting', () => {
    expect(retentionGate(s, fm({ call_type: '"personal"' }, 'x'))?.retention_skipped).toBe('personal')
  })
})

describe('retainExtraction routing', () => {
  it('sales: filters, stamps the CallType and audits counts only', () => {
    const md = fm({ mode: '"sales"', date: '2026-10-01' }, SALES_BODY)
    const out = retainExtraction(s, extraction(), SALES_BODY, md)
    expect(out.retention_skipped).toBeUndefined()
    expect(out.call_type).toMatchObject({ category: 'sales', source: 'mode' })
    expect(out.signals.map((x) => x.statement)).toEqual(['Renewal in Q3'])
    expect(out.account?.name).toBe('Acme')
    const call = audit.mock.calls.find((c) => c[0] === 'brain.retention_filtered')
    expect(call?.[1]).toMatchObject({ outcome: 'filtered', route: 'sales', call_category: 'sales' })
    expect(JSON.stringify(call)).not.toMatch(/Claire|cancer|daughter|deck/)
  })

  it('unknown (no model verdict, or below 0.7) stores nothing and is flagged', () => {
    const md = fm({ mode: '"meeting"' }, SALES_BODY)
    expect(retainExtraction(s, extraction(), SALES_BODY, md).retention_skipped).toBe('unclassified')
    const weak = extraction({ call_type: { category: 'sales', confidence: 0.5 } })
    expect(retainExtraction(s, weak, SALES_BODY, md).retention_skipped).toBe('unclassified')
  })

  it('a confident model verdict routes a generic meeting', () => {
    const md = fm({ mode: '"meeting"' }, SALES_BODY)
    const x = extraction({ call_type: { category: 'sales', confidence: 0.9 } })
    const out = retainExtraction(s, x, SALES_BODY, md)
    expect(out.call_type).toMatchObject({ category: 'sales', source: 'model' })
  })

  it('an explicit label overrides the model', () => {
    const md = fm({ mode: '"meeting"', call_type: '"internal/team_sync"' }, SALES_BODY)
    const x = extraction({ call_type: { category: 'sales', confidence: 0.99 } })
    const out = retainExtraction(s, x, SALES_BODY, md)
    expect(out.call_type).toMatchObject({ category: 'internal', source: 'user' })
    expect(out.people).toEqual([])
    expect(out.account).toBeNull()
    expect(out.commitments.map((c) => c.text)).toEqual(['Send the deck'])
  })

  it('recruiting: no account or deal, retention hint 12 months from the interview', () => {
    const md = fm({ mode: '"interview"', date: '2026-01-15T10:00:00.000Z' }, SALES_BODY)
    const out = retainExtraction(s, extraction(), SALES_BODY, md)
    expect(out.call_type?.category).toBe('recruiting')
    expect(out.account).toBeNull()
    expect(out.deal).toBeNull()
    expect(out.retain_until).toBe('2027-01-15')
  })

  it('a skip marker is passed through untouched', () => {
    const marker = policySkipMarker('confidential')
    expect(retainExtraction(s, marker, '', 'x')).toBe(marker)
  })
})

describe('recordRetentionSkip', () => {
  it('writes the ingest-log entry with reason and CallType, and audits the reason code only', async () => {
    const idx = { ingested: {}, revision: 0 } as unknown as BrainIndex
    const marker = policySkipMarker('unclassified', { category: 'unknown', source: 'model', confidence: 0.4 })
    await recordRetentionSkip(marker, 'a.md', 'v1', [undefined, undefined], async (m) => m(idx))
    expect(idx.ingested['a.md']).toMatchObject({
      ok: true,
      skipped: 'unclassified',
      needsClassification: true,
      callType: { category: 'unknown' }
    })
    expect(audit).toHaveBeenCalledWith(
      'brain.retention_filtered',
      expect.objectContaining({ skip_reason: 'unclassified' })
    )
  })

  it('a meeting the user marked Personal is recorded as Personal, not as needing a call type', async () => {
    const idx = { ingested: {}, revision: 0 } as unknown as BrainIndex
    const marker = policySkipMarker('personal', { category: 'personal', source: 'user', confidence: 1 })
    await recordRetentionSkip(marker, 'p.md', 'v1', [undefined, undefined], async (m) => m(idx))
    expect(idx.ingested['p.md']).toMatchObject({
      ok: true,
      skipped: 'personal',
      callType: { category: 'personal', source: 'user' }
    })
    expect(idx.ingested['p.md']?.needsClassification).toBeUndefined()
  })

  it('a Personal verdict from the model is recorded as Personal too', async () => {
    const idx = { ingested: {}, revision: 0 } as unknown as BrainIndex
    const marker = policySkipMarker('personal', { category: 'personal', source: 'model', confidence: 0.9 })
    await recordRetentionSkip(marker, 'q.md', 'v1', [undefined, undefined], async (m) => m(idx))
    expect(idx.ingested['q.md']).toMatchObject({
      ok: true,
      skipped: 'personal',
      callType: { category: 'personal', source: 'model' }
    })
    expect(idx.ingested['q.md']?.needsClassification).toBeUndefined()
  })
})

describe('reclassifyMeeting', () => {
  it('labels, retracts, then re-ingests, in that order', async () => {
    const calls: string[] = []
    const r = await reclassifyMeeting({ file: 'a.md', currentType: 'sales' }, 'recruiting/screening', {
      label: async () => void calls.push('label'),
      retract: async () => void calls.push('retract'),
      reingest: async () => void calls.push('reingest')
    })
    expect(r).toEqual({ ok: true, changed: true })
    expect(calls).toEqual(['label', 'retract', 'reingest'])
  })

  it('rejects an invalid type and reports the failing step', async () => {
    const deps = {
      label: async () => {},
      retract: async () => {
        throw new Error('x')
      },
      reingest: async () => {}
    }
    expect(await reclassifyMeeting({ file: 'a.md' }, 'bogus', deps)).toEqual({ ok: false, reason: 'invalid-type' })
    expect(await reclassifyMeeting({ file: 'a.md' }, 'internal', deps)).toEqual({ ok: false, reason: 'retract-failed' })
  })

  it('is a no-op when the type is unchanged', async () => {
    const deps = { label: vi.fn(), retract: vi.fn(), reingest: vi.fn() }
    expect(await reclassifyMeeting({ file: 'a.md', currentType: 'internal' }, 'internal', deps)).toEqual({
      ok: true,
      changed: false
    })
    expect(deps.retract).not.toHaveBeenCalled()
  })
})

describe('classifier feed: title, attendee domains and own domains', () => {
  const OWN = ['mantu.com']
  it('reads the title and the attendee domains from the meeting record', () => {
    const md = fm({ title: '"Q3 renewal review"', attendees: '"Ana <ana@acme.com>, tony@mantu.com"' }, 'x')
    expect(classifyMeetingDeterministic(md, OWN)).toEqual({
      category: 'sales',
      source: 'calendar',
      confidence: 0.8
    })
  })
  it('an internal-only invite is internal even with a customer keyword in the title', () => {
    const md = fm({ title: '"Demo prep"', attendees: '"a@mantu.com, b@mantu.com"' }, 'x')
    expect(classifyMeetingDeterministic(md, OWN)).toMatchObject({ category: 'internal', source: 'calendar' })
    expect(classifyMeetingDeterministic(md, [])).not.toMatchObject({ category: 'internal' })
  })
  it('uses the installed own-domain provider by default, and survives a throwing provider', () => {
    const md = fm({ attendees: '"a@mantu.com"' }, 'x')
    expect(classifyMeetingDeterministic(md)).toBeNull()
    setOwnDomainsProvider(() => ['mantu.com'])
    expect(classifyMeetingDeterministic(md)).toMatchObject({ category: 'internal' })
    setOwnDomainsProvider(() => {
      throw new Error('signed out')
    })
    expect(classifyMeetingDeterministic(md)).toBeNull()
    setOwnDomainsProvider(() => [])
  })
  it('a title alone routes an interview to recruiting through the gate', () => {
    setAdminBrainRetentionPolicy({ employment: 'exclude' })
    expect(retentionGate(s, fm({ title: '"Candidate interview: Dev"' }, 'x'))?.retention_skipped).toBe(
      'employment_excluded'
    )
  })

  it('a generic stored mode yields to an interview title, and an explicit sales mode does not', () => {
    setAdminBrainRetentionPolicy({ employment: 'exclude' })
    const title = '"Candidate interview: Dev"'
    expect(retentionGate(s, fm({ mode: '"general"', title }, 'x'))?.retention_skipped).toBe('employment_excluded')
    expect(retentionGate(s, fm({ mode: '"meeting"', title }, 'x'))?.retention_skipped).toBe('employment_excluded')
    expect(retentionGate(s, fm({ mode: '"sales"', title }, 'x'))).toBeNull()
  })
})

describe('a policy change to employment exclude', () => {
  it('runs the retraction handler for exclude, and only for exclude', () => {
    const handler = vi.fn(async () => 1)
    setEmploymentExcludedHandler(handler)
    setAdminBrainRetentionPolicy({ employment: 'recruiting' })
    setAdminBrainRetentionPolicy(undefined)
    expect(handler).not.toHaveBeenCalled()
    setAdminBrainRetentionPolicy({ employment: 'exclude' })
    expect(handler).toHaveBeenCalledTimes(1)
    setEmploymentExcludedHandler(null)
  })
  it('a failing retraction is logged, never thrown into the policy setter', async () => {
    setEmploymentExcludedHandler(async () => {
      throw new Error('locked')
    })
    expect(() => setAdminBrainRetentionPolicy({ employment: 'exclude' })).not.toThrow()
    await Promise.resolve()
    setEmploymentExcludedHandler(null)
  })
})

describe('recruiting calls through the stage', () => {
  const TEXT = [
    '**[00:00:01] You:** Tell me about your Go experience please.',
    '**[00:00:09] Them (Sam):** I have eight years of Go experience.'
  ].join('\n\n')
  it('measures the talk share on the transcript and stamps the retention date', () => {
    const md = fm({ mode: '"interview"', date: '2026-10-01' }, TEXT)
    const x = MeetingExtractionSchema.parse({
      recruiting: {
        candidate: 'Sam',
        role: 'Engineer',
        evidence: [{ kind: 'skill', statement: 'Go', quote: 'I have eight years of Go experience' }]
      }
    })
    const out = retainExtraction(s, x, TEXT, md)
    expect(out.call_type).toMatchObject({ category: 'recruiting', source: 'mode' })
    expect(out.retain_until).toBe('2027-10-01')
    expect(out.recruiting?.interviewer_talk_share).toBe(0.5)
    expect(out.recruiting?.evidence).toHaveLength(1)
  })
  it('the ledger row carries the call type so History can show it without reading the extraction', () => {
    const x = MeetingExtractionSchema.parse({
      call_type: { category: 'sales', subtype: 'demo', source: 'mode', confidence: 0.9 }
    })
    expect(okLedgerRecord(x, 'v1', ['d', 'r'])).toMatchObject({
      ok: true,
      callType: { category: 'sales' },
      sourceVersion: 'v1',
      sourceDigest: 'd',
      sourceRootId: 'r'
    })
    expect(okLedgerRecord(MeetingExtractionSchema.parse({}), undefined, undefined)).not.toHaveProperty('callType')
  })
})
