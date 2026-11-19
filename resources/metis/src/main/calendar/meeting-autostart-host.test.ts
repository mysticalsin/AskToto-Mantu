import { afterEach, describe, expect, it, vi } from 'vitest'

const scheduled = vi.hoisted(() => [] as Array<{ run: () => void; delayMs: number; cancelled: boolean }>)
const shown = vi.hoisted(() => [] as Array<Record<string, unknown>>)

vi.mock('../platform-perms', () => ({
  getNativeSpeechPermissions: () => ({ microphone: 'granted', screenRecording: 'granted' })
}))
vi.mock('../infra/scheduler/autostart-deadline', () => ({
  scheduleAutoStartDeadline: (run: () => void, delayMs: number) => {
    const t = { run, delayMs, cancelled: false }
    scheduled.push(t)
    return () => {
      t.cancelled = true
    }
  }
}))
const warn = vi.hoisted(() => vi.fn())
const signedIn = vi.hoisted(() => ({ value: true }))
const outcome = vi.hoisted(() => ({ value: 'allow' as 'allow' | 'defer' | 'drop' }))
vi.mock('../auth', () => ({ requireAuth: () => signedIn.value }))
vi.mock('../logger', () => ({ mainLog: { warn } }))
vi.mock('../quiet-output', () => ({
  showQuietNotification: (o: Record<string, unknown>) => {
    shown.push(o)
    return outcome.value
  }
}))
vi.mock('../store', () => ({ getSettings: () => ({ meetingAutoRecord: true, audioSource: 'mic' }) }))

import type { CalendarEvent } from '@shared/ipc'
import { createMeetingAutoStartHost } from './meeting-autostart-host'

const realPlatform = process.platform
const setPlatform = (value: string): void => {
  Object.defineProperty(process, 'platform', { value })
}
const meeting = (): CalendarEvent => ({
  subject: 'Sync',
  start: new Date().toISOString(),
  end: new Date(Date.now() + 1_800_000).toISOString(),
  allDay: false,
  online: true,
  attendees: 2
})
const makeHost = (toggleListen = vi.fn()) => ({
  toggleListen,
  host: createMeetingAutoStartHost({
    isRecording: () => false,
    isSpeechLeaseActive: () => false,
    toggleListen,
    reveal: () => {}
  })
})

/** The 5 s notice runs out, unless Cancel already cancelled its timer. */
const fireCountdown = (): void => {
  scheduled.find((t) => t.delayMs === 5_000 && !t.cancelled)?.run()
}

afterEach(() => {
  setPlatform(realPlatform)
  scheduled.length = 0
  shown.length = 0
  outcome.value = 'allow'
  signedIn.value = true
  warn.mockClear()
})

describe('createMeetingAutoStartHost', () => {
  it('keeps meeting alerts quiet once a recording is noted', () => {
    const { host } = makeHost()
    expect(host.alertsQuiet()).toBe(false)
    host.noteListening(true)
    expect(host.alertsQuiet()).toBe(true)
  })

  it('announces an automatic start for 5 s, with Cancel on macOS, before recording', () => {
    setPlatform('darwin')
    const { host, toggleListen } = makeHost()
    host.onEventStart(meeting())
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({
      title: 'Recording starts in 5 s: Sync',
      actions: [{ text: 'Cancel' }],
      directRequest: true
    })
    expect(toggleListen).not.toHaveBeenCalled()
    expect(scheduled.some((t) => t.delayMs === 5_000)).toBe(true)
    fireCountdown()
    expect(toggleListen).toHaveBeenCalledTimes(1)
  })

  it('Cancel on the macOS notification starts nothing', () => {
    setPlatform('darwin')
    const { host, toggleListen } = makeHost()
    host.onEventStart(meeting())
    ;(shown[0].onAction as (i: number) => void)(0)
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  it('off macOS the notice says to click it, and the click cancels', () => {
    setPlatform('win32')
    const { host, toggleListen } = makeHost()
    host.onEventStart(meeting())
    expect(shown[0].title).toBe('Recording starts in 5 s: Sync')
    expect(shown[0].actions).toBeUndefined()
    expect(String(shown[0].body)).toContain('Click to cancel')
    ;(shown[0].onClick as () => void)()
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  it('Cancel pressed after the 5 s ran out stops the recording it started', () => {
    setPlatform('darwin')
    let recording = false
    const toggleListen = vi.fn(() => {
      recording = !recording
    })
    const host = createMeetingAutoStartHost({
      isRecording: () => recording,
      isSpeechLeaseActive: () => false,
      toggleListen,
      reveal: () => {}
    })
    host.onEventStart(meeting())
    fireCountdown()
    host.noteListening(true)
    ;(shown[0].onAction as (i: number) => void)(0)
    expect(toggleListen).toHaveBeenCalledTimes(2)
  })

  it.each(['drop', 'defer'] as const)('skips the start and warns when the notice is %s', (result) => {
    setPlatform('darwin')
    outcome.value = result
    const { host, toggleListen } = makeHost()
    host.onEventStart(meeting())
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('does not start when the owner signed out during the 5 s', () => {
    const { host, toggleListen } = makeHost()
    host.onEventStart(meeting())
    signedIn.value = false
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })
})
