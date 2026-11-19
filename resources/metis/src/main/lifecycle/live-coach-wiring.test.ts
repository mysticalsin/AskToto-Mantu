import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_IPC } from '@shared/live-coach/analysis'
import { noteRecording } from '../features/live-coach/recording-session'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { bootstrapLiveCoach } from './live-coach-wiring'

vi.mock('../secrets', () => ({ encryptSecret: (plain: string) => Buffer.from(plain), decryptSecret: String }))

function boot(harness: { isPackaged: boolean; flag: string | undefined }) {
  const channels: string[] = []
  bootstrapLiveCoach({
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
/** Lets the harness's dynamic import, if it was started, finish and register. */
const settle = async (): Promise<void> => {
  await vi.dynamicImportSettled()
  for (let n = 0; n < 5; n++) await Promise.resolve()
}

describe('bootstrapLiveCoach', () => {
  it('registers the coach channels, including consent, in every build', async () => {
    const channels = boot({ isPackaged: true, flag: undefined })
    await settle()
    for (const channel of Object.values(LIVE_COACH_IPC)) expect(channels).toContain(channel)
  })

  it('a packaged build registers no live-coach-qa channel, even with the flag set', async () => {
    const channels = boot({ isPackaged: true, flag: '1' })
    await settle()
    expect(channels.filter((c) => c.startsWith('live-coach-qa:'))).toEqual([])
  })

  it('an unpackaged build without the flag registers none either', async () => {
    const channels = boot({ isPackaged: false, flag: undefined })
    await settle()
    expect(channels.filter((c) => c.startsWith('live-coach-qa:'))).toEqual([])
  })

  it('an unpackaged build with the flag registers the harness channels', async () => {
    const channels = boot({ isPackaged: false, flag: '1' })
    await settle()
    expect(channels.filter((c) => c.startsWith('live-coach-qa:')).length).toBeGreaterThan(0)
  })

  describe('consent follows the recording main owns', () => {
    const SET = { meetingKey: '7', state: 'accepted' }
    async function consentSetWith(harness: { isPackaged: boolean; flag: string | undefined }) {
      const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
      const consent = { get: vi.fn(async () => 'accepted' as const), set: vi.fn(async () => true) }
      bootstrapLiveCoach({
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
})
