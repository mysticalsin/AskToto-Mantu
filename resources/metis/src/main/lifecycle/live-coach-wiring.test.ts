import { describe, expect, it, vi } from 'vitest'
import { LIVE_COACH_IPC } from '@shared/live-coach/analysis'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { bootstrapLiveCoach } from './live-coach-wiring'

function boot(harness: { isPackaged: boolean; flag: string | undefined }) {
  const channels: string[] = []
  bootstrapLiveCoach({
    ipcMain: { handle: vi.fn((channel: string) => void channels.push(channel)) },
    authorizeSender: (() => null) as unknown as AuthorizeSender,
    requireAuth: () => true,
    providerDeps: () => ({}) as never,
    coachingAllowed: () => true,
    coachingOff: () => false,
    consent: { get: async () => 'unset', set: async () => false },
    harness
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
})
