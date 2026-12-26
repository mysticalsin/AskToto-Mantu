import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRIEF_DUE_EVENT } from '@shared/live-coach/brief'
import { createProductionBrief, seedBrainIntoProfile, type ProductionBriefHost } from './live-coach-brief-wiring'

const mocks = vi.hoisted(() => ({
  seedBrainFixture: vi.fn(async (_fixture: string, _io: unknown) => true),
  startSchedule: vi.fn((_deps: unknown) => () => undefined),
  meetingsFolder: vi.fn((_settings: unknown) => ''),
  settings: vi.fn(
    (): { readable: boolean; settings: { encryptTranscripts: boolean; meetingsFolder?: string } } | null => null
  ),
  send: vi.fn(),
  email: vi.fn((): string | undefined => undefined),
  calendar: vi.fn(async (_nowMs: number): Promise<unknown[] | null> => null),
  recallStatus: vi.fn(),
  confidential: vi.fn(),
  loadPerson: vi.fn(),
  loadDeal: vi.fn(),
  aliasMap: vi.fn(() => new Map<string, { kind: string; id: string; displayName: string }>()),
  portSpy: vi.fn(),
  entitySlugs: vi.fn(),
  peopleBatch: vi.fn()
}))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [{ webContents: { send: mocks.send } }] } }))
vi.mock('../logger', () => ({ auditLog: vi.fn(), mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../secrets', () => ({ encryptSecret: (plain: string) => Buffer.from(plain), decryptSecret: String }))
vi.mock('../auth', () => ({ authStatus: () => ({ signedIn: true, email: mocks.email() }) }))
vi.mock('../brain/recall-status', () => ({ brainRecallStatus: mocks.recallStatus }))
vi.mock('../brain/confidential-memo', () => ({ readConfidentialMeetingsMemo: mocks.confidential }))
vi.mock('../brain/corrections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../brain/corrections')>()),
  readAliasMap: mocks.aliasMap
}))
vi.mock('../brain/alias-map-load', () => ({ loadAliasMap: async () => mocks.aliasMap() }))
vi.mock('../brain/people-batch', () => ({ loadPeopleBatch: mocks.peopleBatch }))
vi.mock('../brain/store', () => ({
  loadAccount: vi.fn(),
  loadDeal: mocks.loadDeal,
  loadEntitySlugs: mocks.entitySlugs,
  loadPerson: mocks.loadPerson,
  readIndexAsync: vi.fn(),
  writeAccount: vi.fn(),
  writeIndex: vi.fn(),
  writePerson: vi.fn()
}))
vi.mock('../calendar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../calendar')>()),
  calendarUpcomingForCoach: mocks.calendar
}))
vi.mock('../settings-observation', () => ({ getPublishedSettingsObservation: mocks.settings }))
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: mocks.meetingsFolder, writeSaved: vi.fn() }))
vi.mock('../features/live-coach/qa-brain-seed', () => ({ seedBrainFixture: mocks.seedBrainFixture }))
vi.mock('../features/live-coach/brief-cache-store', () => ({
  createBriefCache: () => ({ get: async () => null, put: async () => undefined })
}))
vi.mock('../infra/scheduler/coach-brief-schedule', () => ({ startCoachBriefSchedule: mocks.startSchedule }))
vi.mock('../features/live-coach/brief-brain-port', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/live-coach/brief-brain-port')>()
  return {
    ...actual,
    createBrainBriefPort: (io: unknown) => {
      mocks.portSpy(io)
      return actual.createBrainBriefPort(io as never)
    }
  }
})

const PROFILE = join('synthetic', 'profile')

beforeEach(() => {
  mocks.settings.mockReturnValue({ readable: true, settings: { encryptTranscripts: false } })
  mocks.meetingsFolder.mockReturnValue(join(PROFILE, 'Meetings'))
})
afterEach(() => vi.clearAllMocks())

describe('seeding the brain from the QA harness', () => {
  it('is refused when no profile folder was given, and nothing is written', async () => {
    await expect(seedBrainIntoProfile('acme-account', {})).resolves.toBe(false)
    await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: '  ' })).resolves.toBe(false)
    expect(mocks.seedBrainFixture).not.toHaveBeenCalled()
  })

  it('is refused when the meetings folder is not inside the profile folder', async () => {
    for (const outside of [
      join('synthetic', 'onedrive', 'Meetings'),
      join('synthetic', 'profile-other', 'Meetings'),
      join(PROFILE, '..', 'Meetings')
    ]) {
      mocks.meetingsFolder.mockReturnValue(outside)
      await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: PROFILE })).resolves.toBe(false)
    }
    expect(mocks.seedBrainFixture).not.toHaveBeenCalled()
  })

  it('writes when the profile folder is given and the meetings folder is inside it', async () => {
    await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: PROFILE })).resolves.toBe(true)
    expect(mocks.seedBrainFixture).toHaveBeenCalledTimes(1)
    expect(mocks.seedBrainFixture.mock.calls[0]![0]).toBe('acme-account')
  })

  describe('a symlink cannot carry the meetings folder out of the profile', () => {
    const roots: string[] = []
    afterEach(() => {
      while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
    })
    function layout() {
      const root = mkdtempSync(join(tmpdir(), 'synthetic-seed-'))
      roots.push(root)
      const profile = join(root, 'profile')
      const outside = join(root, 'outside')
      mkdirSync(join(profile, 'real'), { recursive: true })
      mkdirSync(join(outside, 'Meetings'), { recursive: true })
      symlinkSync(outside, join(profile, 'link'))
      return { profile, outside }
    }

    it('is refused when a link inside the profile leads out of it', async () => {
      const { profile } = layout()
      mocks.meetingsFolder.mockReturnValue(join(profile, 'link', 'Meetings'))
      await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: profile })).resolves.toBe(false)
      expect(mocks.seedBrainFixture).not.toHaveBeenCalled()
    })

    it('writes for a real folder inside the profile, even one not created yet', async () => {
      const { profile } = layout()
      mocks.meetingsFolder.mockReturnValue(join(profile, 'real', 'Meetings'))
      await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: profile })).resolves.toBe(true)
    })

    it('checks the configured meetings folder first, so nothing is copied forward from a folder outside the profile', async () => {
      const { profile, outside } = layout()
      mocks.settings.mockReturnValue({
        readable: true,
        settings: { encryptTranscripts: false, meetingsFolder: join(outside, 'Meetings') }
      })
      mocks.meetingsFolder.mockReturnValue(join(profile, 'real', 'Meetings'))
      await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: profile })).resolves.toBe(false)
      expect(mocks.meetingsFolder).not.toHaveBeenCalled()
      expect(mocks.seedBrainFixture).not.toHaveBeenCalled()
    })

    it('checks a configured folder that is a link out of the profile the same way', async () => {
      const { profile } = layout()
      mocks.settings.mockReturnValue({
        readable: true,
        settings: { encryptTranscripts: false, meetingsFolder: join(profile, 'link', 'Meetings') }
      })
      await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: profile })).resolves.toBe(false)
      expect(mocks.meetingsFolder).not.toHaveBeenCalled()
    })

    it('goes on to resolve the folder when the configured one is inside the profile', async () => {
      const { profile } = layout()
      mocks.settings.mockReturnValue({
        readable: true,
        settings: { encryptTranscripts: false, meetingsFolder: join(profile, 'real', 'Meetings') }
      })
      mocks.meetingsFolder.mockReturnValue(join(profile, 'real', 'Meetings'))
      await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: profile })).resolves.toBe(true)
      expect(mocks.meetingsFolder).toHaveBeenCalledTimes(1)
    })
  })

  it('is refused when the settings cannot be read', async () => {
    mocks.settings.mockReturnValue(null)
    await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: PROFILE })).resolves.toBe(false)
    expect(mocks.seedBrainFixture).not.toHaveBeenCalled()
  })
})

describe('the production brief', () => {
  const host = (over: Partial<ProductionBriefHost> = {}): ProductionBriefHost => ({
    app: { getPath: () => PROFILE },
    ownerSession: { currentOwnerKey: () => 'a'.repeat(64), currentTenantKey: () => 'b'.repeat(64) },
    partition: () => 'a1'.repeat(12),
    requireAuth: () => true,
    coachingAllowed: () => true,
    harnessCalendar: () => null,
    harnessCallLive: () => false,
    ...over
  })

  it('reads the brain only through the brain store, the recall status and the confidential set', () => {
    createProductionBrief(host())
    const io = mocks.portSpy.mock.calls[0]![0] as Record<string, unknown>
    expect(Object.keys(io).sort()).toEqual([
      'accounts',
      'agendaHistory',
      'aliasToAccount',
      'confidential',
      'deal',
      'ownDomains',
      'ownOrg',
      'person',
      'recallStatus',
      'self',
      'settings',
      'unplaced'
    ])
    expect(io.recallStatus).toBe(mocks.recallStatus)
    expect(io.confidential).toBe(mocks.confidential)
  })

  it('loads a person or a deal through the brain store, by the file a stored name points at', async () => {
    mocks.aliasMap.mockReturnValueOnce(
      new Map([['jane-roe', { kind: 'person', id: 'jane-doe', displayName: 'Jane Roe' }]])
    )
    createProductionBrief(host())
    const io = mocks.portSpy.mock.lastCall![0] as Record<
      'person' | 'deal',
      (s: unknown, name: string) => Promise<unknown>
    >
    const settings = { encryptTranscripts: false }
    await io.person(settings, 'Jane Roe')
    await io.deal(settings, 'Acme Renewal')
    expect(mocks.loadPerson).toHaveBeenLastCalledWith(settings, 'jane-doe')
    expect(mocks.loadDeal).toHaveBeenLastCalledWith(settings, 'acme-renewal')
  })

  it('finds people with no company through the brain store, and keeps only those', async () => {
    mocks.entitySlugs.mockResolvedValue(['sam', 'kim'])
    mocks.peopleBatch.mockResolvedValue([{ name: 'Sam' }, { name: 'Kim', account: 'acme' }])
    createProductionBrief(host())
    const io = mocks.portSpy.mock.calls[0]![0] as { unplaced(settings: unknown): Promise<unknown[]> }
    const settings = { encryptTranscripts: false }
    await expect(io.unplaced(settings)).resolves.toEqual([{ name: 'Sam' }])
    expect(mocks.entitySlugs).toHaveBeenCalledWith(settings, 'person')
    expect(mocks.peopleBatch).toHaveBeenCalledWith(settings, ['sam', 'kim'])
  })

  it("names the signed-in user's own organisation, and none for a public mail address or when signed out", () => {
    createProductionBrief(host())
    const io = mocks.portSpy.mock.calls[0]![0] as { ownOrg(): string | null }
    mocks.email.mockReturnValue('lee@mail.initech.com')
    expect(io.ownOrg?.()).toBe('initech')
    mocks.email.mockReturnValue('lee@gmail.com')
    expect(io.ownOrg?.()).toBeNull()
    mocks.email.mockReturnValue(undefined)
    expect(io.ownOrg?.()).toBeNull()
  })

  it('builds no brief while the harness has a call going, and starts the timer once', async () => {
    mocks.calendar.mockResolvedValue([])
    const { service } = createProductionBrief(host({ harnessCallLive: () => true }))
    await expect(service.get()).resolves.toEqual({ kind: 'unavailable' })
    await expect(service.refresh()).resolves.toEqual({ kind: 'unavailable' })
    expect(mocks.calendar).not.toHaveBeenCalled()
    expect(mocks.startSchedule).toHaveBeenCalledTimes(1)
  })

  it('reads the calendar when no call is going', async () => {
    mocks.calendar.mockResolvedValue([])
    const { service } = createProductionBrief(host())
    await expect(service.get()).resolves.toEqual({ kind: 'empty' })
    expect(mocks.calendar).toHaveBeenCalledTimes(1)
  })

  it('is unavailable and reads nothing while no verified owner is in force', async () => {
    mocks.calendar.mockResolvedValue([])
    const { service } = createProductionBrief(
      host({ ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null } })
    )
    await expect(service.get()).resolves.toEqual({ kind: 'unavailable' })
    expect(mocks.calendar).not.toHaveBeenCalled()
  })

  describe('whether a held brief is for the meeting under way', () => {
    const event = (startMs: number) => ({
      subject: 'Acme sync',
      startMs,
      endMs: startMs + 30 * 60_000,
      allDay: false,
      sensitivity: null,
      attendeeOrgs: []
    })

    it('is yes for a calendar meeting under way and no for one that is still far ahead', async () => {
      const running = Date.now() - 5 * 60_000
      const ahead = Date.now() + 20 * 60_000
      mocks.calendar.mockResolvedValue([event(running), event(ahead)])
      const { service } = createProductionBrief(host())
      await expect(service.inProgress(String(running))).resolves.toBe(true)
      await expect(service.inProgress(String(ahead))).resolves.toBe(false)
    })

    it('a harness call stands in for the harness meeting, even a few minutes ahead, and the real calendar is not read', async () => {
      const start = Date.now() + 8 * 60_000
      const { service } = createProductionBrief(host({ harnessCalendar: () => [event(start)] }))
      await expect(service.inProgress(String(start))).resolves.toBe(true)
      await expect(service.inProgress(String(start + 1000))).resolves.toBe(false)
      expect(mocks.calendar).not.toHaveBeenCalled()
    })

    it('is no and reads nothing while no verified owner is in force', async () => {
      const running = Date.now() - 5 * 60_000
      mocks.calendar.mockResolvedValue([event(running)])
      const { service } = createProductionBrief(
        host({ ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null } })
      )
      await expect(service.inProgress(String(running))).resolves.toBe(false)
      expect(mocks.calendar).not.toHaveBeenCalled()
    })
  })

  describe('a T-10 that fires while an earlier call is still recording', () => {
    type Timer = { next(nowMs: number): Promise<{ meetingKey: string } | null>; onDue(key: string): Promise<void> }
    const startMs = () => Date.now() + 5 * 60_000
    function boot() {
      const call = { live: true }
      const start = startMs()
      mocks.calendar.mockResolvedValue([
        {
          subject: 'Acme sync',
          startMs: start,
          endMs: start + 3_600_000,
          allDay: false,
          sensitivity: null,
          attendeeOrgs: []
        }
      ])
      createProductionBrief(host({ harnessCallLive: () => call.live }))
      const timer = mocks.startSchedule.mock.calls[0]![0] as Timer
      return { call, start, timer }
    }

    it('builds the brief at once, even though the call is live, and tells the page nothing yet', async () => {
      const { timer } = boot()
      const key = (await timer.next(Date.now()))!.meetingKey
      await timer.onDue(key)
      // the brain was asked, which a live call used to prevent
      expect(mocks.recallStatus).toHaveBeenCalled()
      expect(mocks.send).not.toHaveBeenCalled()
    })

    it('tells the page when the call ends and the meeting has not started', async () => {
      const { call, timer } = boot()
      const key = (await timer.next(Date.now()))!.meetingKey
      await timer.onDue(key)
      await timer.next(Date.now())
      expect(mocks.send).not.toHaveBeenCalled()
      call.live = false
      await timer.next(Date.now())
      expect(mocks.send).toHaveBeenCalledTimes(1)
      expect(mocks.send).toHaveBeenCalledWith(BRIEF_DUE_EVENT, { meetingKey: key })
      await timer.next(Date.now())
      expect(mocks.send).toHaveBeenCalledTimes(1)
    })

    it('says nothing when the call outlasts the start of the meeting', async () => {
      const { call, timer, start } = boot()
      const key = (await timer.next(Date.now()))!.meetingKey
      await timer.onDue(key)
      call.live = false
      await timer.next(start + 1)
      expect(mocks.send).not.toHaveBeenCalled()
    })

    it('with no call going the page is told at once, as before', async () => {
      const { call, timer } = boot()
      call.live = false
      const key = (await timer.next(Date.now()))!.meetingKey
      await timer.onDue(key)
      expect(mocks.send).toHaveBeenCalledWith(BRIEF_DUE_EVENT, { meetingKey: key })
    })
  })
})
