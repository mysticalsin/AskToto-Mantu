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
  authStatus: () => ({ signedIn: true, email: 'owner@mantu.example', domain: 'mantu.example' }),
  authSessionGeneration: () => 1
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

  it('does not replay the cached account after the session generation changes', async () => {
    let generation = 1
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      generation: () => generation
    })
    await service.get()
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(1)
    generation = 2
    await service.get()
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(2)
  })

  it('sign-out then the same meeting key does not replay the previous account', async () => {
    let generation = 1
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      generation: () => generation
    })
    await service.get()
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(1)
    generation = 2
    service.reset()
    await service.get()
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(2)
  })

  it('auth-changed clears the pin so a null title does not write', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      generation: () => 1
    })
    await service.get()
    service.pin()
    service.reset()
    await expect(service.link({ file: '2026-11-29-cleared.md', title: null })).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('does not write a null title from a pin of another session generation', async () => {
    let generation = 1
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      generation: () => generation
    })
    await service.get()
    service.pin()
    generation = 2
    await expect(service.link({ file: '2026-11-29-stale.md', title: null })).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('does not write when the session changes while the account row is loading', async () => {
    let generation = 1
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const shaped = northwindEntities()
    mocks.loadAccount.mockImplementation(async () => {
      calls += 1
      if (calls > 1) {
        generation = 2
        await gate
      }
      return { ...shaped.account, meetings }
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      generation: () => generation
    })
    await service.get()
    service.pin()
    const linked = service.link({ file: '2026-11-29-race.md', title: null })
    release()
    await expect(linked).resolves.toBe(false)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('answers unavailable, not no history, for unreadable settings and reads once they are readable', async () => {
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null
    })
    mocks.settings.mockReturnValue({ readable: false, settings: {} })
    await expect(service.get()).resolves.toEqual({ kind: 'unavailable' })
    await expect(service.get()).resolves.toEqual({ kind: 'unavailable' })
    mocks.settings.mockReturnValue({ readable: true, settings: {} })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(1)
  })

  it('fills the strip and the pinned account from a brain slower than the budget', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.loadEntitySlugs.mockImplementation(async () => {
      await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      budgetMs: 20
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'loading' })
    await expect(service.get()).resolves.toMatchObject({ kind: 'loading' })
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(1)
    release?.()
    service.pin()
    await expect(service.link({ file: '2026-11-29-quarterly.md', title: null })).resolves.toBe(true)
    await vi.waitFor(() => expect(mocks.writeAccount).toHaveBeenCalledTimes(1))
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(1)
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    expect(mocks.loadEntitySlugs).toHaveBeenCalledTimes(1)
  })

  it('writes the day the person lived, also in the evening west of UTC', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Toronto'
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-30T01:30:00Z') })
    try {
      const service = createProductionCoachContext({
        harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
        heldNews: () => null
      })
      await expect(service.get()).resolves.toMatchObject({ kind: 'ready' })
      service.pin()
      const file = '2026-11-29_2030-quarterly.md'
      await expect(service.link({ file, title: null })).resolves.toBe(true)
      expect(meetings.find((item) => item.file === file)?.date).toBe('2026-11-29')
    } finally {
      vi.useRealTimers()
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it("never writes a null-title link onto an account other than the current meeting's", async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null,
      budgetMs: 20
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.loadEntitySlugs.mockImplementation(async () => {
      await gate
      return ['northwind-example']
    })
    events = [event('Fabrikam Sample kickoff', 'fabrikam.example')]
    await service.get()
    events = [event('Northwind Example quarterly review', 'northwind.example')]
    await service.get()
    release?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
    mocks.loadEntitySlugs.mockImplementation(() => new Promise<never>(() => undefined))
    events = [event('Contoso Sample intro', 'contoso.example')]
    await expect(service.get()).resolves.toMatchObject({ kind: 'loading', title: 'Contoso Sample intro' })
    service.pin()
    await expect(service.link({ file: '2026-11-29-quarterly.md', title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('queues a link when the read is still slow at Listen stop and applies it when that meeting resolves', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.loadEntitySlugs.mockImplementation(async () => {
      await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      budgetMs: 20
    })
    await expect(service.get()).resolves.toMatchObject({ kind: 'loading' })
    service.pin()
    const file = '2026-11-29-slow.md'
    await expect(service.link({ file, title: null })).resolves.toBe(true)
    expect(mocks.writeAccount).not.toHaveBeenCalled()
    release()
    await vi.waitFor(() => expect(mocks.writeAccount).toHaveBeenCalledTimes(1))
    expect(meetings.find((item) => item.file === file)?.title).toBe('Northwind Example quarterly review')
  })

  it('applies a queued link to the meeting it was queued for after the calendar moved on', async () => {
    let events = [event('Northwind Example quarterly review', 'northwind.example')]
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.loadEntitySlugs.mockImplementation(async () => {
      await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => events,
      heldNews: () => null,
      budgetMs: 20
    })
    await service.get()
    service.pin()
    events = []
    await service.link({ file: '2026-11-29-moved.md', title: 'Northwind Example quarterly review' })
    release()
    await vi.waitFor(() => expect(mocks.writeAccount).toHaveBeenCalledTimes(1))
    expect(mocks.loadAccount).toHaveBeenCalledWith(expect.anything(), 'northwind-example')
  })

  it('drops a queued link on sign-out before the read resolves', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.loadEntitySlugs.mockImplementation(async () => {
      await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      budgetMs: 20
    })
    await service.get()
    service.pin()
    await expect(service.link({ file: '2026-11-29-signout.md', title: null })).resolves.toBe(true)
    service.reset()
    release()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it('drops a queued link when the session generation changes before the read resolves', async () => {
    let generation = 1
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.loadEntitySlugs.mockImplementation(async () => {
      await gate
      return ['northwind-example']
    })
    const service = createProductionCoachContext({
      harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
      heldNews: () => null,
      budgetMs: 20,
      generation: () => generation
    })
    await service.get()
    await expect(service.link({ file: '2026-11-29-gen.md', title: null })).resolves.toBe(true)
    generation = 2
    release()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(mocks.writeAccount).not.toHaveBeenCalled()
  })

  it("keeps the same meeting's last published account on screen when its refresh hangs", async () => {
    let now = Date.now()
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      let hang = false
      mocks.loadEntitySlugs.mockImplementation(async () => {
        if (hang) await new Promise<never>(() => undefined)
        return ['northwind-example']
      })
      const service = createProductionCoachContext({
        harnessCalendar: () => [event('Northwind Example quarterly review', 'northwind.example')],
        heldNews: () => null,
        budgetMs: 20
      })
      await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
      now += 120_000
      hang = true
      await expect(service.get()).resolves.toMatchObject({ kind: 'ready', company: 'Northwind Example' })
    } finally {
      spy.mockRestore()
    }
  })
})
