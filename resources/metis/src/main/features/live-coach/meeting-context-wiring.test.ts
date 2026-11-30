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
  settings: vi.fn((): { readable: boolean; settings: Record<string, never> } | null => ({
    readable: true,
    settings: {}
  })),
  calendar: vi.fn(async (): Promise<CalendarEventWithSensitivity[] | null> => null)
}))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../logger', () => ({ auditLog: vi.fn(), mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../../auth', () => ({
  authStatus: () => ({ signedIn: true, email: 'owner@mantu.example', domain: 'mantu.example' })
}))
vi.mock('../../brain/corrections', () => ({ readAliasMap: () => new Map() }))
vi.mock('../../brain/own-domains', () => ({ deriveOwnDomains: () => ['mantu.example'] }))
vi.mock('../../brain/publish', () => ({ readConfidentialMeetings: mocks.confidential }))
vi.mock('../../brain/store', () => ({
  loadAccount: mocks.loadAccount,
  loadDeal: mocks.loadDeal,
  loadEntitySlugs: mocks.loadEntitySlugs,
  loadPerson: mocks.loadPerson,
  writeAccount: mocks.writeAccount
}))
vi.mock('../../calendar', () => ({ calendarUpcomingForCoach: mocks.calendar }))
vi.mock('../../settings-observation', () => ({ getPublishedSettingsObservation: mocks.settings }))

function event(subject: string, domain: string, sensitivity = 'normal'): CalendarEventWithSensitivity {
  const now = Date.now()
  return {
    subject,
    startMs: now - 60_000,
    endMs: now + 30 * 60_000,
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
    expect(value.kind).toBe('none')
    expect(mocks.loadEntitySlugs).not.toHaveBeenCalled()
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

  it('keeps the in-progress meeting over an upcoming meeting inside the early-join window', async () => {
    const now = Date.now()
    let events: CalendarEventWithSensitivity[] = [
      {
        ...event('Northwind Example quarterly review', 'northwind.example'),
        startMs: now - 30 * 60_000,
        endMs: now + 10 * 60_000
      },
      {
        ...event('Fabrikam Sample kickoff', 'fabrikam.example'),
        startMs: now + 90_000,
        endMs: now + 30 * 60_000
      }
    ]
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
  })

  it('picks an upcoming meeting inside the early-join window when nothing is in progress', async () => {
    const now = Date.now()
    const service = createProductionCoachContext({
      harnessCalendar: () => [
        {
          ...event('Northwind Example quarterly review', 'northwind.example'),
          startMs: now + 90_000,
          endMs: now + 30 * 60_000
        }
      ],
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
  })

  it('restores the shown account on a fresh cache hit after another meeting timed out', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })

    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.loadEntitySlugs.mockImplementationOnce(async () => {
      await gate
      return ['northwind-example']
    })
    events = [event('Fabrikam Sample kickoff', 'fabrikam.example')]
    const hung = service.get()
    await new Promise((resolve) => setTimeout(resolve, 1_700))
    await expect(hung).resolves.toEqual({ kind: 'unavailable' })

    events = [event('Northwind Example quarterly review', 'northwind.example')]
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    service.pin()

    events = [event('Other Co sync', 'other.example')]
    await expect(service.get()).resolves.toMatchObject({ kind: 'none' })

    const file = '2026-11-29-quarterly.md'
    await expect(service.link({ file, title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).toHaveBeenCalledTimes(1)
    expect(meetings.find((item) => item.file === file)?.title).toBe('Northwind Example quarterly review')

    release()
    await Promise.resolve()
  })
})
