import { describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema } from '@shared/brain'
import { buildExternalPreBrief } from '../calendar/external-prebrief'
import { resolveCompany } from '../features/company-intel/resolve'
import { outsideDomains } from '../features/live-coach/meeting-context'
import { buildDailyDigest } from '../features/memos/daily-digest'
import { loadMembers } from './account-members'
import { retractField } from './retract-entity'
import { retainExtraction } from './retention-stage'
import { shownClaim } from './shown-claim'
import { ownPromiseOwners, speakerLines } from './who-said'

vi.mock('../logger', () => ({
  auditLog: vi.fn(),
  setAuditActor: vi.fn(), // the calendar loads auth.ts, which calls this while it loads
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
// No erased people here; forget-suppress.test.ts covers the suppression list and its disk read.
vi.mock('./forget-suppress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./forget-suppress')>()),
  suppressForgotten: (_s: unknown, extraction: unknown) => ({ extraction, changed: 0 })
}))

const EVENT = {
  subject: 'Quarterly planning',
  start: '2026-12-23T15:00:00.000Z',
  end: '2026-12-23T16:00:00.000Z'
} as never
const NO_DOMAIN = { isExternal: true, externalAttendees: [], externalDomains: [] }
const unreadable = async () => ({ kind: 'unavailable' }) as never

describe('what briefs state as known', () => {
  it('does not use the meeting subject as a company, nor claim a first meeting when history was not read', async () => {
    const brief = await buildExternalPreBrief(EVENT, NO_DOMAIN, unreadable)
    expect(brief.company).toBe('External contact')
    expect(brief.fallbackLine).toBeNull()
  })

  it('matches a memo on whole words only', async () => {
    const memo = { id: 'm1', title: 'Note', transcript: 'the annual budget', tags: [] }
    const info = {
      isExternal: true,
      externalAttendees: [{ name: 'Ann', email: 'ann@acme.com', domain: 'acme.com' }],
      externalDomains: ['acme.com']
    }
    const brief = await buildExternalPreBrief(EVENT, info, unreadable, Date.now(), { memos: [memo as never] })
    expect(brief.recentMemos ?? []).toEqual([])
  })

  it('treats a sister brand as the own organisation', () => {
    const query = { title: 'Sync', orgs: [], domains: ['amaris.com'], ownDomains: ['mantu.com'] }
    expect(outsideDomains(query)).toEqual([])
    expect(resolveCompany({ title: 'Sync', attendeeDomains: ['amaris.com'], ownDomains: ['mantu.com'] })).toBeNull()
  })

  it('finds an account member stored by display name, also after a rename', async () => {
    const alias = new Map([['jane-roe', { kind: 'person' as const, id: 'jane-doe', displayName: 'Jane Roe' }]])
    const seen: string[] = []
    await loadMembers(['Jane Roe', 'Bo Li', 'bo-li'], 'person', alias, async (slug) => {
      seen.push(slug)
      return null
    })
    expect(seen).toEqual(['jane-doe', 'bo-li'])
  })

  it('labels a looked-up or inferred value', () => {
    const base = { value: 'Director', date: '2026-10-01', state: 'extracted' as const, superseded: [] }
    const looked = { ...base, source_file: 'monid-linkedin', confidence: 'EXTRACTED' as const }
    expect(shownClaim('Director', looked)).toBe('Director (from LinkedIn, not confirmed)')
    const inferred = { ...base, source_file: '', confidence: 'INFERRED' as const }
    expect(shownClaim('Director', inferred)).toBe('Director (not confirmed)')
    expect(shownClaim('Director', { ...inferred, state: 'pinned' })).toBe('Director')
    expect((shownClaim('Director', looked, 45) ?? '').length <= 45).toBe(true)
  })

  it('does not restore a migrated value as typed by the user', () => {
    const next = retractField(
      {
        value: 'B',
        source_file: 'x.md',
        date: '2026-10-02',
        confidence: 'EXTRACTED',
        state: 'extracted',
        superseded: [{ value: 'A', date: '2026-10-01', source_file: '', confidence: 'INFERRED' }]
      },
      'x.md',
      { fields: 0, history: 0 } as never
    )
    expect(next?.state).toBe('extracted')
  })
})

describe('whose promise', () => {
  const by = (list: { by: string }[]) => list.map((c) => c.by)

  it('reads every word for the user as you', () => {
    const list = [{ by: 'me' }, { by: 'Alex Kim' }, { by: 'them' }]
    expect(by(ownPromiseOwners(list, 'Alex Kim', [], ''))).toEqual(['you', 'you', 'them'])
  })

  it('gives a teammate meeting you-promises to the teammate', () => {
    expect(by(ownPromiseOwners([{ by: 'you' }, { by: 'Alex Kim' }], 'Alex Kim', [], 'Sam'))).toEqual(['Sam', 'you'])
  })

  it('keeps an internal promise filed under the user name', () => {
    const x = MeetingExtractionSchema.parse({
      schema_version: 2,
      source_file: 'a.md',
      date: '2026-10-01',
      call_type: { category: 'internal', confidence: 0.9 },
      commitments: [{ by: 'Alex Kim', text: 'send the deck', quote: 'I will send the deck' }]
    })
    const md = '---\nmode: meeting\n---\n\n**[10:00:00] You:** I will send the deck\n'
    const out = retainExtraction({ profile: { name: 'Alex Kim' } } as never, x, md, md)
    expect(by(out.commitments)).toEqual(['you'])
  })
})

describe('a promise in a teammate folder is renamed once', () => {
  const user = 'Alex Tremblay'
  const md = '---\nmode: meeting\n---\n\n**[10:00:00] You:** I will send the deck\n'
  const s = { profile: { name: user } } as never
  // Ingest runs the retention stage, stores the result, then the merge names the owners.
  const owners = (category: 'internal' | 'sales', team: string): string[] => {
    const x = MeetingExtractionSchema.parse({
      schema_version: 2,
      source_file: 'a.md',
      date: '2026-10-01',
      call_type: { category, confidence: 0.9 },
      source_team: team,
      commitments: [
        { by: user, text: 'send the deck', quote: 'I will send the deck' },
        { by: 'you', text: 'book the room', quote: 'I will send the deck' }
      ]
    })
    const stored = retainExtraction(s, x, md, md)
    return ownPromiseOwners(stored.commitments, user, speakerLines(md), team).map((c) => c.by)
  }

  it.each(['internal', 'sales'] as const)('%s meeting', (category) => {
    expect(owners(category, 'Marc')).toEqual(['you', 'Marc'])
    expect(owners(category, '')).toEqual(['you', 'you'])
  })
})

describe('daily digest', () => {
  it('files an evening meeting on its local day and clock', () => {
    const at = '2026-12-23T01:30:00.000Z'
    const local = new Date(at)
    const pad = (n: number) => String(n).padStart(2, '0')
    const day = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`
    const digest = buildDailyDigest({ date: day, meetings: [{ id: 'a', title: 'A', timestamp: at }] })
    expect(digest.meetingCount).toBe(1)
    expect(digest.blocks[0].slotStart.slice(0, 2)).toBe(pad(local.getHours()))
  })
})
