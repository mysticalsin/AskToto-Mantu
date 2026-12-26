import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountEntity } from '@shared/brain'
import type { CalendarEventWithSensitivity } from '../../calendar'
import { createProductionCoachContext } from './meeting-context-wiring'
import { northwindEntities } from './qa-brain-seed'

const mocks = vi.hoisted(() => ({
  loadAccount: vi.fn(),
  loadDeal: vi.fn(),
  loadEntitySlugs: vi.fn(),
  loadPerson: vi.fn(),
  writeAccount: vi.fn(),
  confidential: vi.fn(async () => new Set<string>()),
  agenda: vi.fn((): unknown[] => []),
  settings: vi.fn((): { readable: boolean; settings: Record<string, never> } | null => ({
    readable: true,
    settings: {}
  })),
  calendar: vi.fn(async (): Promise<CalendarEventWithSensitivity[] | null> => null)
}))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../logger', () => ({ auditLog: vi.fn(), mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../../auth', () => ({
  authStatus: () => ({ signedIn: true, email: 'owner@mantu.example', domain: 'mantu.example' }),
  authSessionGeneration: () => 1
}))
vi.mock('../../brain/agenda-memory', () => ({
  queryAgendaMemory: mocks.agenda,
  seeAgendaMemory: async () => undefined
}))
vi.mock('../../brain/alias-map-load', () => ({ loadAliasMap: async () => new Map() }))
vi.mock('../../brain/own-domains', () => ({ deriveOwnDomains: () => ['mantu.example'] }))
vi.mock('../../brain/confidential-memo', () => ({ readConfidentialMeetingsMemo: mocks.confidential }))
vi.mock('../../brain/store', () => ({
  loadAccount: mocks.loadAccount,
  loadDeal: mocks.loadDeal,
  loadEntitySlugs: mocks.loadEntitySlugs,
  loadPerson: mocks.loadPerson,
  writeAccount: mocks.writeAccount
}))
vi.mock('../../calendar', () => ({ calendarUpcomingForCoach: mocks.calendar }))
vi.mock('../../settings-observation', () => ({ getPublishedSettingsObservation: mocks.settings }))

function event(
  subject: string,
  domain: string,
  sensitivity = 'normal',
  times?: { startMs: number; endMs: number }
): CalendarEventWithSensitivity {
  const now = Date.now()
  return {
    subject,
    startMs: times?.startMs ?? now - 60_000,
    endMs: times?.endMs ?? now + 30 * 60_000,
    allDay: false,
    sensitivity,
    attendeeOrgs: [domain.split('.')[0] ?? ''],
    attendeeDomains: [domain]
  }
}

describe('coach context wiring', () => {
  let meetings: AccountEntity['meetings']

  beforeEach(() => {
    vi.clearAllMocks()
    const shaped = northwindEntities()
    meetings = [...shaped.account.meetings]
    mocks.loadEntitySlugs.mockResolvedValue(['northwind-example'])
    mocks.loadAccount.mockImplementation(async () => ({ ...shaped.account, meetings }))
    mocks.loadPerson.mockImplementation(async (_settings: unknown, slug: string) => shaped.people[slug] ?? null)
    mocks.loadDeal.mockResolvedValue(shaped.deal)
    mocks.writeAccount.mockImplementation(async (_settings: unknown, _id: string, next: AccountEntity) => {
      meetings = [...next.meetings]
    })
    mocks.settings.mockReturnValue({ readable: true, settings: {} })
  })

  it('lists the user nowhere, claims no meeting for an invite, and prints days', async () => {
    const shaped = northwindEntities()
    meetings = [{ file: 'old.md', date: '2026-11-10T15:30:00.000Z', title: 'Northwind Example kickoff' }]
    mocks.settings.mockReturnValue({ readable: true, settings: { profile: { name: 'Alex' } } as never })
    mocks.loadPerson.mockImplementation(async (_s: unknown, slug: string) =>
      slug === Object.keys(shaped.people)[0] ? { ...shaped.people[slug]!, name: 'Alex' } : shaped.people[slug]
    )
    const attendees = [
      { name: 'Alex Martin', email: 'alex.martin@fabrikam.example' },
      { name: 'Tom Baker', email: 'tom@northwind.example' }
    ]
    const hit = (date: string, endMs: number, people = attendees) => ({
      record: { date, endMs, attendees: people }
    })
    mocks.agenda.mockReturnValue([
      hit('2026-12-01', Date.now() + 3_600_000, [{ name: 'Nia Cole', email: 'nia@northwind.example' }]),
      hit('2026-11-10', Date.now() - 3_600_000)
    ])
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    const ready = await service.get()
    expect(ready.kind).toBe('ready')
    if (ready.kind !== 'ready') return
    const names = ready.people.map((person) => person.name)
    expect(names.filter((name) => name.startsWith('Alex'))).toEqual([])
    expect(names).not.toContain('Nia Cole')
    expect(ready.people.find((person) => person.name === 'Tom Baker')?.role).toBe('invited 2026-11-10')
    expect(ready.meetings.map((meeting) => meeting.date)).toEqual(['2026-11-10'])
  })

  it('still knows who was invited before when many meetings are coming up', async () => {
    const hit = (date: string, endMs: number, name: string) => ({
      record: { date, endMs, attendees: [{ name, email: `${name.split(' ')[0]}@northwind.example` }] }
    })
    const coming = Array.from({ length: 8 }, (_, i) => hit('2026-12-01', Date.now() + (i + 1) * 3_600_000, 'Nia Cole'))
    const ranked = [...coming, hit('2026-11-10', Date.now() - 3_600_000, 'Tom Baker')]
    mocks.agenda.mockImplementation((...args: unknown[]) =>
      ranked.slice(0, (args[2] as { maxResults: number }).maxResults)
    )
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    const ready = await service.get()
    expect(ready.kind).toBe('ready')
    if (ready.kind === 'ready') expect(ready.people.map((person) => person.name)).toContain('Tom Baker')
    mocks.agenda.mockReset()
  })

  it('keeps the resolved account when a later calendar event is a different company', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null
    })
    const ready = await service.get()
    expect(ready).toMatchObject({
      kind: 'ready',
      company: 'Northwind Example',
      accountId: 'northwind-example'
    })
    if (ready.kind !== 'ready') return
    expect(ready.people.map((person) => person.name)).toEqual(['Avery Quinn', 'Sam Ortiz'])
    expect(ready.meetings).toHaveLength(2)
    expect(ready.wins).toHaveLength(1)
    expect(ready.news).toEqual([])
    expect(ready.newsGap).toBe('no-cached-news')

    events = [event('Other Co sync', 'other.example')]
    await expect(
      service.link({ file: '2026-11-29-quarterly.md', title: 'Northwind Example quarterly review' })
    ).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.some((item) => item.file === '2026-11-29-quarterly.md')).toBe(true)
    expect(meetings.find((item) => item.file === '2026-11-29-quarterly.md')?.title).toBe(
      'Northwind Example quarterly review'
    )
    await expect(
      service.link({ file: '2026-11-29-quarterly.md', title: '  northwind example quarterly review  ' })
    ).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.find((item) => item.file === '2026-11-29-quarterly.md')?.title).toBe(
      'Northwind Example quarterly review'
    )

    const later = await service.get()
    expect(later.kind).toBe('none')
    if (later.kind === 'none') expect(later.line).toMatch(/No history with/)
  })

  it('skips a private event and does not link before a context was shown', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example', 'private')],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'empty' })
    await expect(
      service.link({ file: '2026-11-29-quarterly.md', title: 'Northwind Example quarterly review' })
    ).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('does not link a different meeting onto the account that was shown', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    await expect(service.link({ file: '2026-01-01-internal.md', title: 'Internal sync' })).resolves.toBe(false)
    await expect(service.link({ file: '../note.md', title: 'Northwind Example quarterly review' })).resolves.toBe(false)
    await expect(service.link({ file: '2026-11-29-quarterly.md', title: '   ' })).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('stores the calendar subject when the review title differs only by case and space', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready' })
    await expect(
      service.link({ file: '2026-11-29-quarterly.md', title: '  NORTHWIND EXAMPLE QUARTERLY REVIEW  ' })
    ).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.find((item) => item.file === '2026-11-29-quarterly.md')?.title).toBe(
      'Northwind Example quarterly review'
    )
  })

  it('does not let a stale ready read restore the account after a newer meeting has no history', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let waits = 0
    mocks.loadEntitySlugs.mockImplementation(async () => {
      waits += 1
      if (waits === 1) await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null
    })
    const first = service.get()
    await vi.waitFor(() => expect(waits).toBe(1))
    events = [event('Other Co sync', 'other.example')]
    await expect(service.get()).resolves.toMatchObject({ kind: 'none' })
    release()
    await expect(first).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    await expect(
      service.link({ file: '2026-11-29-quarterly.md', title: 'Northwind Example quarterly review' })
    ).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('drops the shown account after a later meeting has no history', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    events = [event('Other Co sync', 'other.example')]
    const later = await service.get()
    expect(later.kind).toBe('none')
    await expect(
      service.link({ file: '2026-11-29-quarterly.md', title: 'Northwind Example quarterly review' })
    ).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('drops cached headlines that belong to a different company', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => ({
        company: 'Fabrikam Sample',
        items: [
          {
            text: 'Fabrikam Sample opens a plant.',
            source: 'Reuters',
            sourceId: 'gdelt-news',
            date: '2026-11-01'
          }
        ]
      })
    })
    const value = await service.get()
    expect(value.kind).toBe('ready')
    if (value.kind !== 'ready') return
    expect(value.news).toEqual([])
    expect(value.newsGap).toBe('no-cached-news')
  })

  it('keeps a cached headline when it names this account', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => ({
        company: 'Northwind',
        items: [
          {
            text: 'Northwind Example opens a sample warehouse.',
            source: 'Reuters',
            sourceId: 'gdelt-news',
            date: '2026-11-01'
          }
        ]
      })
    })
    const value = await service.get()
    expect(value.kind).toBe('ready')
    if (value.kind !== 'ready') return
    expect(value.news).toEqual([
      { text: 'Northwind Example opens a sample warehouse.', source: 'Reuters', date: '2026-11-01' }
    ])
    expect(value.newsGap).toBeNull()
  })

  it('does not read the brain when settings are unreadable', async () => {
    mocks.settings.mockReturnValue(null)
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    const value = await service.get()
    expect(value.kind).toBe('unavailable')
    expect(mocks.loadEntitySlugs).not.toHaveBeenCalled()
  })

  it('gives no context when which meetings are confidential cannot be checked', async () => {
    mocks.confidential.mockRejectedValueOnce(new Error('The brain index could not be read.'))
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    const value = await service.get()
    expect(value.kind).toBe('unavailable')
  })

  it('writes a null title onto the pinned account after the calendar has moved on', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    service.pin()
    events = [event('Other Co sync', 'other.example')]
    await expect(service.get()).resolves.toMatchObject({ kind: 'none' })
    const file = '2026-11-29-quarterly.md'
    await expect(service.link({ file, title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.find((item) => item.file === file)?.title).toBe('Northwind Example quarterly review')
    await expect(service.link({ file, title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
  })

  it('links a null title from the shown account when pin has not run yet', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready' })
    const file = '2026-11-29-quarterly.md'
    await expect(service.link({ file, title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.find((item) => item.file === file)?.title).toBe('Northwind Example quarterly review')
    await expect(service.link({ file, title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
  })

  it('refuses a null title once the shown account is cleared and nothing was pinned', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready' })
    events = [event('Other Co sync', 'other.example')]
    await expect(service.get()).resolves.toMatchObject({ kind: 'none' })
    await expect(service.link({ file: '2026-11-29-quarterly.md', title: null })).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('does not write a null title when the account row cannot be loaded', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready' })
    mocks.loadAccount.mockClear()
    mocks.loadAccount.mockResolvedValueOnce(null)
    await expect(service.link({ file: '2026-11-29-quarterly.md', title: null })).resolves.toBe(false)
    expect(mocks.loadAccount).toHaveBeenCalledTimes(1)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
    await expect(service.link({ file: '../note.md', title: null })).resolves.toBe(false)
  })

  it('keeps the newer calendar subject when an older read resolves during the load', async () => {
    const pending: Array<(rows: CalendarEventWithSensitivity[] | null) => void> = []
    mocks.calendar.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve)
        })
    )
    let releaseSlug: () => void = () => undefined
    const slugGate = new Promise<void>((resolve) => {
      releaseSlug = resolve
    })
    let slugWaits = 0
    mocks.loadEntitySlugs.mockImplementation(async () => {
      slugWaits += 1
      if (slugWaits === 1) await slugGate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({ harnessCalendar: () => null, heldNews: () => null })
    const older = service.get()
    const newer = service.get()
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    pending[1]?.([event('Newer Subject', 'northwind.example')])
    await vi.waitFor(() => expect(slugWaits).toBe(1))
    pending[0]?.([event('Older Subject', 'northwind.example')])
    await Promise.resolve()
    releaseSlug()
    await newer
    const file = '2026-11-29-quarterly.md'
    await expect(service.link({ file, title: 'Newer Subject' })).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.find((item) => item.file === file)?.title).toBe('Newer Subject')
    await older
  })

  it('keeps Northwind when it is in progress and Fabrikam starts in 90 seconds', async () => {
    const now = Date.now()
    const service = createProductionCoachContext({
      harnessCalendar: () => [
        event('Northwind Example quarterly review', 'northwind.example', 'normal', {
          startMs: now - 20 * 60_000,
          endMs: now + 20 * 60_000
        }),
        event('Fabrikam Sample kickoff', 'fabrikam.example', 'normal', {
          startMs: now + 90_000,
          endMs: now + 50 * 60_000
        })
      ],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({
      kind: 'ready',
      company: 'Northwind Example',
      accountId: 'northwind-example'
    })
    service.pin()
    const file = '2026-11-29-quarterly.md'
    await expect(service.link({ file, title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.find((item) => item.file === file)?.title).toBe('Northwind Example quarterly review')
  })

  it('picks Fabrikam when no meeting has started and Fabrikam starts in 90 seconds', async () => {
    const now = Date.now()
    const service = createProductionCoachContext({
      harnessCalendar: () => [
        event('Fabrikam Sample kickoff', 'fabrikam.example', 'normal', {
          startMs: now + 90_000,
          endMs: now + 50 * 60_000
        })
      ],
      heldNews: () => null
    })
    const value = await service.get()
    expect(value.kind).toBe('none')
    if (value.kind === 'none') expect(value.company).toBe('Fabrikam Sample kickoff')
    service.pin()
    await expect(service.link({ file: '2026-11-29-quarterly.md', title: null })).resolves.toBe(false)
  })

  it('picks the sooner meeting when none has started', async () => {
    const now = Date.now()
    const service = createProductionCoachContext({
      harnessCalendar: () => [
        event('Fabrikam Sample kickoff', 'fabrikam.example', 'normal', {
          startMs: now + 90_000,
          endMs: now + 50 * 60_000
        }),
        event('Contoso Sample pilot', 'contoso.example', 'normal', {
          startMs: now + 30_000,
          endMs: now + 40 * 60_000
        })
      ],
      heldNews: () => null
    })
    const value = await service.get()
    expect(value.kind).toBe('none')
    if (value.kind === 'none') expect(value.company).toBe('Contoso Sample pilot')
  })

  it('hands over at the boundary once the next meeting has started, and not before', async () => {
    const now = Date.now()
    const north = event('Northwind Example quarterly review', 'northwind.example', 'normal', {
      startMs: now - 30 * 60_000,
      endMs: now + 30 * 60_000
    })
    const notYet = createProductionCoachContext({
      harnessCalendar: () => [
        north,
        event('Fabrikam Sample kickoff', 'fabrikam.example', 'normal', {
          startMs: now + 2_000,
          endMs: now + 40 * 60_000
        })
      ],
      heldNews: () => null
    })
    await expect(notYet.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })

    const started = createProductionCoachContext({
      harnessCalendar: () => [
        north,
        event('Fabrikam Sample kickoff', 'fabrikam.example', 'normal', {
          startMs: now - 1,
          endMs: now + 40 * 60_000
        })
      ],
      heldNews: () => null
    })
    const handed = await started.get()
    expect(handed.kind).toBe('none')
    if (handed.kind === 'none') expect(handed.company).toBe('Fabrikam Sample kickoff')

    const ended = createProductionCoachContext({
      harnessCalendar: () => [
        event('Northwind Example quarterly review', 'northwind.example', 'normal', {
          startMs: now - 30 * 60_000,
          endMs: now
        }),
        event('Fabrikam Sample kickoff', 'fabrikam.example', 'normal', {
          startMs: now,
          endMs: now + 40 * 60_000
        })
      ],
      heldNews: () => null
    })
    const next = await ended.get()
    expect(next.kind).toBe('none')
    if (next.kind === 'none') expect(next.company).toBe('Fabrikam Sample kickoff')
  })

  it('does not let a meeting that starts in exactly two minutes displace the one under way', async () => {
    const now = Date.now()
    const service = createProductionCoachContext({
      harnessCalendar: () => [
        event('Northwind Example quarterly review', 'northwind.example', 'normal', {
          startMs: now - 20 * 60_000,
          endMs: now + 20 * 60_000
        }),
        event('Fabrikam Sample kickoff', 'fabrikam.example', 'normal', {
          startMs: now + 2 * 60_000,
          endMs: now + 50 * 60_000
        })
      ],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    service.pin()
    await expect(service.link({ file: '2026-11-29-quarterly.md', title: null })).resolves.toBe(true)
  })

  it('a hung read for another meeting shows nothing, then returning restores and links the account', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let waits = 0
    mocks.loadEntitySlugs.mockImplementation(async () => {
      waits += 1
      if (waits > 1) await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null,
      budgetMs: 40
    })
    try {
      await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
      events = [event('Other Co sync', 'other.example')]
      const started = Date.now()
      const hung = await service.get()
      expect(Date.now() - started).toBeLessThan(400)
      expect(hung).toMatchObject({ kind: 'loading', title: 'Other Co sync' })
      service.pin()
      await expect(service.link({ file: '2026-11-29-other.md', title: null })).resolves.toBe(true)
      expect(mocks.writeAccount).not.toHaveBeenCalled()
      events = [event('Northwind Example quarterly review', 'northwind.example')]
      await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
      service.pin()
      const file = '2026-11-29-quarterly.md'
      await expect(service.link({ file, title: null })).resolves.toBe(true)
      expect(meetings.find((item) => item.file === file)?.title).toBe('Northwind Example quarterly review')
    } finally {
      release()
    }
  })

  it('drops the fallback once the hung read finishes with no history', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let waits = 0
    mocks.loadEntitySlugs.mockImplementation(async () => {
      waits += 1
      if (waits === 2) await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null,
      budgetMs: 40
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    events = [event('Other Co sync', 'other.example')]
    const hung = await service.get()
    expect(hung).toMatchObject({ kind: 'loading', title: 'Other Co sync' })
    await expect(service.link({ file: '2026-11-29-during.md', title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
    release()
    await vi.waitFor(async () => {
      await expect(service.get()).resolves.toMatchObject({ kind: 'none' })
    })
    await expect(service.link({ file: '2026-11-29-after.md', title: null })).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })
})
