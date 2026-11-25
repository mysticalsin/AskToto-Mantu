import { describe, expect, it, vi } from 'vitest'
import type { PlatformPermissions, ScreenDiagnosisState } from '@shared/screen-permission'
import { isListenRightsNotice, isMeetingAudioNote, LISTEN_RIGHTS_MSG, listenPreflight } from './listen-preflight'
import { runListenToggle, type StartWatchdog } from './listen-toggle'

const perms = (state: ScreenDiagnosisState): PlatformPermissions => ({
  microphone: 'granted',
  screenRecording: state === 'granted' ? 'granted' : 'denied',
  screenDiagnosis: { state, reasons: [], action: 'none', duplicates: [], grantedFor: null, repairFailed: false }
})
const pre = (source: string, state: ScreenDiagnosisState, windows = false) =>
  listenPreflight({ source, windows, getPermissions: async () => perms(state) })

describe('Listen preflight (the capture-rights source of truth)', () => {
  it('rights denied or not turned on: an actionable state, never a microphone-only start', async () => {
    for (const state of ['not-asked', 'denied', 'needs-relaunch', 'not-effective', 'restricted'] as const) {
      expect(await pre('both', state)).toBe('fix')
      expect(await pre('system', state)).toBe('fix')
    }
  })
  it('granted: Listen starts with system audio, no banner', async () => {
    expect(await pre('both', 'granted')).toBe('start')
    expect(await pre('system', 'granted')).toBe('start')
  })
  it('a microphone-only source never needs the right; Windows loopback needs no grant', async () => {
    expect(await pre('mic', 'denied')).toBe('start')
    expect(await pre('both', 'denied', true)).toBe('start')
  })
  it('an unreadable answer starts Listen (the real capture decides), as before', async () => {
    const result = await listenPreflight({
      source: 'both',
      windows: false,
      getPermissions: async () => {
        throw new Error('ipc')
      }
    })
    expect(result).toBe('start')
  })
  it('recognises its own message and the meeting-audio notes, not microphone ones', () => {
    expect(isListenRightsNotice(LISTEN_RIGHTS_MSG)).toBe(true)
    expect(isListenRightsNotice('Saving your meeting...')).toBe(false)
    expect(
      isMeetingAudioNote('System audio needs Screen Recording permission. Listening to microphone only; grant it')
    ).toBe(true)
    expect(isMeetingAudioNote("Couldn't start the microphone.")).toBe(false)
  })
})

describe('the Listen toggle with a preflight', () => {
  const watchdog = (): StartWatchdog => ({ arm: vi.fn(), disarm: vi.fn(), dispose: vi.fn() })
  const run = async (result: 'start' | 'fix') => {
    const actions = {
      startListen: vi.fn(),
      endReview: vi.fn(),
      notify: vi.fn(),
      watchdog: watchdog(),
      preflight: async () => result
    }
    runListenToggle({ listening: false, stopInProgress: false }, actions)
    await Promise.resolve()
    await Promise.resolve()
    return actions
  }
  it('fix: says meeting audio is off, once, and does not start', async () => {
    const a = await run('fix')
    expect(a.notify).toHaveBeenCalledWith(LISTEN_RIGHTS_MSG)
    expect(a.startListen).not.toHaveBeenCalled()
  })
  it('start: starts exactly as before, no notice', async () => {
    const a = await run('start')
    expect(a.startListen).toHaveBeenCalledTimes(1)
    expect(a.notify).not.toHaveBeenCalled()
  })
  it('without a preflight the start is still synchronous', () => {
    const startListen = vi.fn()
    runListenToggle(
      { listening: false, stopInProgress: false },
      { startListen, endReview: vi.fn(), notify: vi.fn(), watchdog: watchdog() }
    )
    expect(startListen).toHaveBeenCalledTimes(1)
  })
})
