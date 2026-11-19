import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProductionBrief, seedBrainIntoProfile, type ProductionBriefHost } from './live-coach-brief-wiring'

const mocks = vi.hoisted(() => ({
  seedBrainFixture: vi.fn(async (_fixture: string, _io: unknown) => true),
  startSchedule: vi.fn((_deps: unknown) => () => undefined),
  meetingsFolder: vi.fn((_settings: unknown) => ''),
  settings: vi.fn((): { readable: boolean; settings: { encryptTranscripts: boolean } } | null => null),
  email: vi.fn((): string | undefined => undefined),
  calendar: vi.fn(async (_nowMs: number): Promise<unknown[] | null> => null),
  recallStatus: vi.fn(),
  confidential: vi.fn(),
  loadPerson: vi.fn(),
  loadDeal: vi.fn(),
  portSpy: vi.fn()
}))

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ auditLog: vi.fn(), mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
vi.mock('../secrets', () => ({ encryptSecret: (plain: string) => Buffer.from(plain), decryptSecret: String }))
vi.mock('../auth', () => ({ authStatus: () => ({ signedIn: true, email: mocks.email() }) }))
vi.mock('../brain/recall-status', () => ({ brainRecallStatus: mocks.recallStatus }))
vi.mock('../brain/publish', () => ({ readConfidentialMeetings: mocks.confidential }))
vi.mock('../brain/store', () => ({
  loadAccount: vi.fn(),
  loadDeal: mocks.loadDeal,
  loadEntitySlugs: vi.fn(),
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

  it('is refused when the settings cannot be read', async () => {
    mocks.settings.mockReturnValue(null)
    await expect(seedBrainIntoProfile('acme-account', { ASKTOTO_USERDATA: PROFILE })).resolves.toBe(false)
    expect(mocks.seedBrainFixture).not.toHaveBeenCalled()
  })
})

describe('the production brief', () => {
  const host = (over: Partial<ProductionBriefHost> = {}): ProductionBriefHost => ({
    app: { getPath: () => PROFILE },
    ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null },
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
      'confidential',
      'deal',
      'ownOrg',
      'person',
      'recallStatus',
      'settings'
    ])
    expect(io.recallStatus).toBe(mocks.recallStatus)
    expect(io.confidential).toBe(mocks.confidential)
    expect(io.person).toBe(mocks.loadPerson)
    expect(io.deal).toBe(mocks.loadDeal)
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
})
