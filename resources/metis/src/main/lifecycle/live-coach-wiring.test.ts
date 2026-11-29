import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_IPC } from '@shared/live-coach/analysis'
import type { BriefResult } from '@shared/live-coach/brief'
import { QA_CHANNELS } from '@shared/live-coach/qa'
import { noteRecording } from '../features/live-coach/recording-session'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { bootstrapLiveCoach } from './live-coach-wiring'

vi.mock('../secrets', () => ({ encryptSecret: (plain: string) => Buffer.from(plain), decryptSecret: String }))

// The harness and the seed are part of every build, so what matters is that they are never made or reached in a
// packaged one: the harness factory is spied around the real one.
const harnessSpy = vi.hoisted(() => ({ created: vi.fn() }))
vi.mock('../features/live-coach/qa-harness', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/live-coach/qa-harness')>()
  return {
    ...actual,
    createQaHarness: () => {
      harnessSpy.created()
      return actual.createQaHarness()
    }
  }
})

// The production brief pulls in the brain, the calendar and a timer: stand it in and watch what is asked of it.
const production = vi.hoisted(() => ({
  seedBrainIntoProfile: vi.fn(async (_fixture: string, _env?: unknown) => true),
  createProductionBrief: vi.fn((_host: { harnessCallLive?: () => boolean }) => ({
    service: {
      get: async () => ({ kind: 'unavailable' as const }),
      refresh: async () => ({ kind: 'unavailable' as const }),
      inProgress: async () => false
    },
    stop: () => undefined
  }))
}))
vi.mock('./live-coach-brief-wiring', () => production)

/** A stand-in brief, so the boot does not build the production one. */
const briefStub = () => ({
  get: vi.fn(async (): Promise<BriefResult> => ({ kind: 'empty' })),
  refresh: vi.fn(async (): Promise<BriefResult> => ({ kind: 'empty' })),
  inProgress: vi.fn(async () => false)
})

function boot(harness: { isPackaged: boolean; flag: string | undefined }) {
  const channels: string[] = []
  bootstrapLiveCoach({
    brief: briefStub(),
    ipcMain: { handle: vi.fn((channel: string) => void channels.push(channel)) },
    authorizeSender: (() => null) as unknown as AuthorizeSender,
    requireAuth: () => true,
    providerDeps: () => ({}) as never,
    coachingAllowed: () => true,
    coachingOff: () => false,
    host: {
      app: { getPath: () => 'synthetic-user-data', isPackaged: harness.isPackaged },
      ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
    },
    consent: { get: async () => 'unset', set: async () => false },
    env: { METIS_COACH_HARNESS: harness.flag }
  })
  return channels
}
/** Lets anything the boot started in the background finish. */
const settle = async (): Promise<void> => {
  for (let n = 0; n < 5; n++) await Promise.resolve()
}

describe('bootstrapLiveCoach', () => {
  afterEach(() => harnessSpy.created.mockClear())

  it('registers the coach channels, including consent, in every build', async () => {
    const channels = boot({ isPackaged: true, flag: undefined })
    await settle()
    for (const channel of Object.values(LIVE_COACH_IPC)) expect(channels).toContain(channel)
  })

  it('a packaged build creates no harness and registers no live-coach-qa channel, even with the flag set', async () => {
    const channels = boot({ isPackaged: true, flag: '1' })
    await settle()
    expect(channels.filter((c) => c.startsWith('live-coach-qa:'))).toEqual([])
    expect(harnessSpy.created).not.toHaveBeenCalled()
  })

  it('an unpackaged build without the flag creates no harness and registers none either', async () => {
    const channels = boot({ isPackaged: false, flag: undefined })
    await settle()
    expect(channels.filter((c) => c.startsWith('live-coach-qa:'))).toEqual([])
    expect(harnessSpy.created).not.toHaveBeenCalled()
  })

  it('an unpackaged build with the flag registers the harness channels', async () => {
    const channels = boot({ isPackaged: false, flag: '1' })
    await settle()
    expect(channels.filter((c) => c.startsWith('live-coach-qa:')).length).toBeGreaterThan(0)
  })

  describe('company intel does not outlive its meeting', () => {
    function bootWithIntel() {
      const intel = {
        sources: vi.fn(() => []),
        test: vi.fn(),
        cues: vi.fn(() => null),
        held: vi.fn(() => null),
        prefetch: vi.fn(),
        reset: vi.fn(),
        end: vi.fn()
      }
      let revoked: (ref: unknown, reason: string) => void = () => {}
      bootstrapLiveCoach({
        brief: briefStub(),
        intel: intel as never,
        ipcMain: { handle: vi.fn() },
        authorizeSender: (() => null) as unknown as AuthorizeSender,
        requireAuth: () => true,
        providerDeps: () => ({}) as never,
        coachingAllowed: () => true,
        coachingOff: () => false,
        host: {
          app: { getPath: () => 'synthetic-user-data', isPackaged: true },
          ownerSession: {
            currentOwnerKey: () => null,
            currentTenantKey: () => null,
            onRevoked: (cb: (ref: unknown, reason: string) => void) => {
              revoked = cb
              return () => undefined
            }
          } as never
        },
        consent: { get: async () => 'unset', set: async () => false },
        env: {}
      })
      return { intel, revoke: (reason: string) => revoked({}, reason) }
    }

    it('signing out or changing the owner resets it; a lock screen or a page reload does not', () => {
      const { intel, revoke } = bootWithIntel()
      revoke('renderer-reset')
      revoke('lock-screen')
      expect(intel.reset).not.toHaveBeenCalled()
      revoke('sign-out')
      revoke('auth-changed')
      expect(intel.reset).toHaveBeenCalledTimes(2)
    })

    it('prefetches company intel with the calendar end when a meeting is due', () => {
      const prefetch = vi.fn(async () => null)
      bootstrapLiveCoach({
        intel: {
          sources: vi.fn(() => []),
          test: vi.fn(),
          cues: vi.fn(() => null),
          held: vi.fn(() => null),
          prefetch,
          reset: vi.fn(),
          end: vi.fn()
        } as never,
        ipcMain: { handle: vi.fn() },
        authorizeSender: (() => null) as unknown as AuthorizeSender,
        requireAuth: () => true,
        providerDeps: () => ({}) as never,
        coachingAllowed: () => true,
        coachingOff: () => false,
        host: {
          app: { getPath: () => 'synthetic-user-data', isPackaged: true },
          ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
        },
        consent: { get: async () => 'unset', set: async () => false },
        env: {}
      })
      const host = production.createProductionBrief.mock.calls.at(-1)?.[0] as {
        onMeetingDue?: (meeting: {
          meetingKey: string
          title: string
          startMs: number
          endMs?: number
          orgs: string[]
          domains?: string[]
          restricted: boolean
        }) => void
      }
      host.onMeetingDue?.({
        meetingKey: '1400',
        title: 'Acme weekly',
        startMs: 1400,
        endMs: 1700,
        orgs: ['acme'],
        domains: ['acme.com'],
        restricted: false
      })
      expect(prefetch).toHaveBeenCalledWith({
        startMs: 1400,
        endMs: 1700,
        title: 'Acme weekly',
        attendeeDomains: ['acme.com']
      })
      production.createProductionBrief.mockClear()
    })

    it('reads pre-call headlines from company intel and copies the published title', async () => {
      const headlines = vi.fn(async () => [
        {
          sourceId: 'gdelt-news',
          sourceName: 'Reuters',
          tier: 'B' as const,
          kind: 'news' as const,
          title: 'Acme opens Lyon office',
          snippet: '',
          url: 'https://www.reuters.com/a',
          date: '2026-11-12'
        },
        {
          sourceId: 'crunchbase',
          sourceName: 'Crunchbase',
          tier: 'B' as const,
          kind: 'news' as const,
          title: 'Invented round',
          snippet: '',
          url: 'https://www.crunchbase.com/a',
          date: '2026-11-12'
        }
      ])
      bootstrapLiveCoach({
        intel: {
          sources: vi.fn(() => []),
          test: vi.fn(),
          cues: vi.fn(() => null),
          held: vi.fn(() => null),
          prefetch: vi.fn(async () => null),
          headlines,
          reset: vi.fn(),
          end: vi.fn()
        } as never,
        ipcMain: { handle: vi.fn() },
        authorizeSender: (() => null) as unknown as AuthorizeSender,
        requireAuth: () => true,
        providerDeps: () => ({}) as never,
        coachingAllowed: () => true,
        coachingOff: () => false,
        host: {
          app: { getPath: () => 'synthetic-user-data', isPackaged: true },
          ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
        },
        consent: { get: async () => 'unset', set: async () => false },
        env: {}
      })
      const host = production.createProductionBrief.mock.calls.at(-1)?.[0] as {
        news?: (meeting: { startMs: number; endMs?: number; title: string; domains?: string[] }) => Promise<{ text: string; source: string; date: string }[]>
      }
      await expect(
        host.news?.({ startMs: 1400, endMs: 1700, title: 'Acme weekly', domains: ['acme.com'] })
      ).resolves.toEqual([{ text: 'Acme opens Lyon office', source: 'Reuters', date: '2026-11-12' }])
      expect(headlines).toHaveBeenCalledWith({
        startMs: 1400,
        endMs: 1700,
        title: 'Acme weekly',
        attendeeDomains: ['acme.com']
      })
      production.createProductionBrief.mockClear()
    })

    it('asks the production brief for the calendar end on the in-progress channel', async () => {
      const info = vi.fn(async () => ({ inProgress: true, plannedEndMs: 1700 }))
      production.createProductionBrief.mockImplementationOnce(() => ({
        service: {
          get: async () => ({ kind: 'unavailable' as const }),
          refresh: async () => ({ kind: 'unavailable' as const }),
          inProgress: async () => false,
          inProgressInfo: info
        },
        stop: () => undefined
      }))
      const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
      bootstrapLiveCoach({
        ipcMain: { handle: (channel: string, fn: never) => void handlers.set(channel, fn) },
        authorizeSender: (() => null) as unknown as AuthorizeSender,
        requireAuth: () => true,
        providerDeps: () => ({}) as never,
        coachingAllowed: () => true,
        coachingOff: () => false,
        host: {
          app: { getPath: () => 'synthetic-user-data', isPackaged: true },
          ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
        },
        consent: { get: async () => 'unset', set: async () => false },
        env: {}
      })
      const reply = await handlers.get(LIVE_COACH_IPC.briefInProgress)?.({ sender: { id: 1 } }, { meetingKey: '1400' })
      expect(reply).toEqual({ inProgress: true, plannedEndMs: 1700 })
      expect(info).toHaveBeenCalledWith('1400')
      production.createProductionBrief.mockClear()
    })

    it('the end of a recording tells it which meeting ended', async () => {
      const { intel } = bootWithIntel()
      const { noteRecording } = await import('../features/live-coach/recording-session')
      noteRecording(true, 1, 777)
      noteRecording(false)
      expect(intel.end).toHaveBeenCalledWith(777)
    })
  })

  describe('consent follows the recording main owns', () => {
    const SET = { meetingKey: '7', state: 'accepted' }
    async function consentSetWith(harness: { isPackaged: boolean; flag: string | undefined }) {
      const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
      const consent = { get: vi.fn(async () => 'accepted' as const), set: vi.fn(async () => true) }
      bootstrapLiveCoach({
        brief: briefStub(),
        ipcMain: { handle: vi.fn((channel: string, fn: never) => void handlers.set(channel, fn)) },
        authorizeSender: (() => null) as unknown as AuthorizeSender,
        requireAuth: () => true,
        providerDeps: () => ({}) as never,
        coachingAllowed: () => true,
        coachingOff: () => false,
        host: {
          app: { getPath: () => 'synthetic-user-data', isPackaged: harness.isPackaged },
          ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
        },
        consent,
        env: { METIS_COACH_HARNESS: harness.flag }
      })
      await settle()
      const reply = await handlers.get(LIVE_COACH_IPC.consentSet)!({ sender: { id: 1 } }, SET)
      return { consent, reply }
    }
    afterEach(() => noteRecording(false))

    it('a decision is refused and nothing is written while main has no recording', async () => {
      const { consent, reply } = await consentSetWith({ isPackaged: true, flag: undefined })
      expect(reply).toEqual({ state: 'unset' })
      expect(consent.set).not.toHaveBeenCalled()
    })

    it('a decision is written while main has a recording', async () => {
      noteRecording(true, 1_000, 7)
      const { consent } = await consentSetWith({ isPackaged: true, flag: undefined })
      expect(consent.set).toHaveBeenCalledWith('7', 'accepted')
    })

    it('the QA harness has no recording of its own, so its meeting may be asked', async () => {
      const { consent } = await consentSetWith({ isPackaged: false, flag: '1' })
      expect(consent.set).toHaveBeenCalledWith('7', 'accepted')
    })
  })

  it('builds the consent store from the app data folder when no stand-in is given', async () => {
    const getPath = vi.fn(() => 'synthetic-user-data')
    bootstrapLiveCoach({
      brief: briefStub(),
      ipcMain: { handle: vi.fn() },
      authorizeSender: (() => null) as unknown as AuthorizeSender,
      requireAuth: () => true,
      providerDeps: () => ({}) as never,
      coachingAllowed: () => true,
      coachingOff: () => false,
      host: {
        app: { getPath, isPackaged: true },
        ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
      }
    })
    await settle()
    expect(getPath).toHaveBeenCalledWith('userData')
  })

  describe('pre-call brief', () => {
    function bootBrief(options: {
      brief?: ReturnType<typeof briefStub>
      isPackaged?: boolean
      flag?: string
      userData?: string
    }) {
      const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
      bootstrapLiveCoach({
        ...(options.brief ? { brief: options.brief } : {}),
        ipcMain: { handle: vi.fn((channel: string, fn: never) => void handlers.set(channel, fn)) },
        authorizeSender: (() => null) as unknown as AuthorizeSender,
        requireAuth: () => true,
        providerDeps: () => ({}) as never,
        coachingAllowed: () => true,
        coachingOff: () => false,
        host: {
          app: { getPath: () => 'synthetic-user-data', isPackaged: options.isPackaged ?? true },
          ownerSession: { currentOwnerKey: () => null, currentTenantKey: () => null }
        },
        consent: { get: async () => 'unset', set: async () => false },
        env: { METIS_COACH_HARNESS: options.flag, ASKTOTO_USERDATA: options.userData }
      })
      return handlers
    }
    const call = (
      h: Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>,
      channel: string,
      raw?: unknown
    ) => h.get(channel)!({ sender: { id: 1 } }, raw)

    afterEach(() => vi.clearAllMocks())

    it('answers the brief channels through the stand-in service and builds no production brief', async () => {
      const brief = briefStub()
      const h = bootBrief({ brief })
      await settle()
      await expect(call(h, LIVE_COACH_IPC.briefGet, {})).resolves.toEqual({ kind: 'empty' })
      expect(brief.get).toHaveBeenCalledTimes(1)
      expect(production.createProductionBrief).not.toHaveBeenCalled()
    })

    it('builds the production brief once at boot, so its T-10 timer runs before anyone asks', async () => {
      const h = bootBrief({})
      await settle()
      expect(production.createProductionBrief).toHaveBeenCalledTimes(1)
      await call(h, LIVE_COACH_IPC.briefGet, {})
      await call(h, LIVE_COACH_IPC.briefRefresh, {})
      expect(production.createProductionBrief).toHaveBeenCalledTimes(1)
    })

    it('the brain seed channel is absent in a packaged build, even with the flag and a profile folder set', async () => {
      const h = bootBrief({ brief: briefStub(), isPackaged: true, flag: '1', userData: 'synthetic-profile' })
      await settle()
      expect([...h.keys()]).not.toContain(QA_CHANNELS.seedBrain)
      expect(production.seedBrainIntoProfile).not.toHaveBeenCalled()
      expect(harnessSpy.created).not.toHaveBeenCalled()
    })

    it('the brain seed channel is absent in an unpackaged build without the flag', async () => {
      const h = bootBrief({ brief: briefStub(), isPackaged: false, flag: undefined })
      await settle()
      expect([...h.keys()]).not.toContain(QA_CHANNELS.seedBrain)
    })

    it('an unpackaged flagged build seeds the profile it was launched with, through the seed channel', async () => {
      const h = bootBrief({ brief: briefStub(), isPackaged: false, flag: '1', userData: 'synthetic-profile' })
      await settle()
      expect([...h.keys()]).toContain(QA_CHANNELS.seedBrain)
      await expect(call(h, QA_CHANNELS.seedBrain, 'acme-account')).resolves.toEqual({ ok: true })
      expect(production.seedBrainIntoProfile).toHaveBeenCalledWith(
        'acme-account',
        expect.objectContaining({ METIS_COACH_HARNESS: '1', ASKTOTO_USERDATA: 'synthetic-profile' })
      )
    })

    it('without a profile folder the seed is refused before it can write anything', async () => {
      const h = bootBrief({ brief: briefStub(), isPackaged: false, flag: '1' })
      await settle()
      await expect(call(h, QA_CHANNELS.seedBrain, 'acme-account')).resolves.toEqual({ ok: false })
      expect(production.seedBrainIntoProfile).not.toHaveBeenCalled()
    })

    it('the production brief sees a harness call as a live call, once lines were fed', async () => {
      const h = bootBrief({ isPackaged: false, flag: '1', userData: 'synthetic-profile' })
      await settle()
      const host = production.createProductionBrief.mock.calls[0]![0]
      expect(host.harnessCallLive?.()).toBe(false)
      await call(h, QA_CHANNELS.feed, [{ speaker: 'them', text: 'hello', t: 5 }])
      expect(host.harnessCallLive?.()).toBe(true)
    })

    it('without the harness the production brief never sees a harness call', async () => {
      bootBrief({ isPackaged: true })
      await settle()
      expect(production.createProductionBrief.mock.calls[0]![0].harnessCallLive?.()).toBe(false)
    })
  })
})
