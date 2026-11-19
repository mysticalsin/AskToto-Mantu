import { afterEach, describe, expect, it, vi } from 'vitest'

const scheduled = vi.hoisted(() => [] as Array<{ run: () => void; delayMs: number; cancelled: boolean }>)
const shown = vi.hoisted(() => [] as Array<Record<string, unknown>>)

const perms = vi.hoisted(() => ({ microphone: 'granted' }))
vi.mock('../platform-perms', () => ({
  getNativeSpeechPermissions: () => ({ microphone: perms.microphone, screenRecording: 'granted' })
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
const sharing = vi.hoisted(() => ({ value: false }))
const outcome = vi.hoisted(() => ({ value: 'allow' as 'allow' | 'defer' | 'drop' }))
vi.mock('../auth', () => ({ requireAuth: () => signedIn.value }))
vi.mock('../logger', () => ({ mainLog: { warn } }))
vi.mock('../quiet-output', () => ({
  isScreenSharing: () => sharing.value,
  showQuietNotification: (o: Record<string, unknown>) => {
    shown.push(o)
    return outcome.value
  }
}))
vi.mock('../store', () => ({ getSettings: () => ({ meetingAutoRecord: true, audioSource: 'mic' }) }))

import type { CalendarEvent } from '@shared/ipc'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
import { createMeetingAutoStartHost, type MeetingAutoStartHost } from './meeting-autostart-host'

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

type Handler = (event: unknown, raw: unknown) => unknown
type Pushed = { id: string; subject: string | null; seconds: number }
/** The overlay: records what main pushes and answers over the fake ipc, as the renderer would. */
const makeOverlay = () => {
  const handlers = new Map<string, Handler>()
  const sent: Array<{ channel: string; payload: unknown }> = []
  return {
    handlers,
    sent,
    ipc: {
      ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) },
      assertMainWindow: vi.fn()
    } as unknown as NonNullable<MeetingAutoStartHost['ipc']>,
    send: (channel: string, payload: unknown) => void sent.push({ channel, payload }),
    pushed: () => sent.find((s) => s.channel === MEETING_COUNTDOWN_IPC.show)?.payload as Pushed | undefined,
    ended: () => sent.filter((s) => s.channel === MEETING_COUNTDOWN_IPC.end),
    /** The renderer rendered the countdown. */
    ack: (id?: string) => handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({}, { id: id ?? makeOverlayId(sent) }),
    cancel: (id?: string) => handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({}, { id: id ?? makeOverlayId(sent) })
  }
}
const makeOverlayId = (sent: Array<{ channel: string; payload: unknown }>): string =>
  (sent.find((s) => s.channel === MEETING_COUNTDOWN_IPC.show)?.payload as { id: string }).id

const makeHost = (toggleListen = vi.fn(), over: Partial<MeetingAutoStartHost> = {}) => {
  const overlay = makeOverlay()
  const reveal = vi.fn()
  return {
    toggleListen,
    overlay,
    reveal,
    host: createMeetingAutoStartHost({
      isRecording: () => false,
      isSpeechLeaseActive: () => false,
      toggleListen,
      reveal,
      ipc: overlay.ipc,
      send: overlay.send,
      ...over
    })
  }
}

/** The 5 s notice runs out, unless Cancel already cancelled its timer. */
const fireCountdown = (): void => {
  scheduled.find((t) => t.delayMs === 5_000 && !t.cancelled)?.run()
}

/** The OS notification handed back by the n-th showQuietNotification call. */
const notice = (index: number): { close: ReturnType<typeof vi.fn> } => {
  const created = { close: vi.fn() }
  expect(shown[index].onCreated).toEqual(expect.any(Function))
  ;(shown[index].onCreated as (n: { close: () => void }) => void)(created)
  return created
}

afterEach(() => {
  setPlatform(realPlatform)
  scheduled.length = 0
  shown.length = 0
  outcome.value = 'allow'
  signedIn.value = true
  sharing.value = false
  perms.microphone = 'granted'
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
    const { host, toggleListen, overlay } = makeHost()
    host.onEventStart(meeting())
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({
      title: 'Recording starts in 5 s: Sync',
      actions: [{ text: 'Cancel' }],
      directRequest: true
    })
    expect(toggleListen).not.toHaveBeenCalled()
    expect(scheduled.some((t) => t.delayMs === 5_000)).toBe(true)
    overlay.ack()
    fireCountdown()
    expect(toggleListen).toHaveBeenCalledTimes(1)
  })

  it('Cancel on the macOS notification starts nothing', () => {
    setPlatform('darwin')
    const { host, toggleListen, overlay } = makeHost()
    host.onEventStart(meeting())
    overlay.ack()
    ;(shown[0].onAction as (i: number) => void)(0)
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  it('Windows also gets a Cancel button on the notice', () => {
    setPlatform('win32')
    const { host } = makeHost()
    host.onEventStart(meeting())
    expect(shown[0].actions).toEqual([{ text: 'Cancel' }])
    expect(shown[0].onAction).toEqual(expect.any(Function))
  })

  it('where there are no buttons the notice says to click it, and the click cancels', () => {
    setPlatform('linux')
    const { host, toggleListen, overlay } = makeHost()
    host.onEventStart(meeting())
    overlay.ack()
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
    const overlay = makeOverlay()
    const host = createMeetingAutoStartHost({
      isRecording: () => recording,
      isSpeechLeaseActive: () => false,
      toggleListen,
      reveal: () => {},
      ipc: overlay.ipc,
      send: overlay.send
    })
    host.onEventStart(meeting())
    overlay.ack()
    fireCountdown()
    host.noteListening(true)
    ;(shown[0].onAction as (i: number) => void)(0)
    expect(toggleListen).toHaveBeenCalledTimes(2)
  })

  it.each(['drop', 'defer'] as const)('still starts after the overlay when the OS notice is %s', (result) => {
    setPlatform('darwin')
    outcome.value = result
    const { host, toggleListen, overlay } = makeHost()
    host.onEventStart(meeting())
    overlay.ack()
    fireCountdown()
    expect(toggleListen).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it('does not start when the owner signed out during the 5 s', () => {
    const { host, toggleListen, overlay } = makeHost()
    host.onEventStart(meeting())
    overlay.ack()
    signedIn.value = false
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  describe('overlay countdown', () => {
    it('reveals the overlay and pushes the countdown with the meeting subject and 5 s', () => {
      const { host, overlay, reveal } = makeHost()
      host.onEventStart(meeting())
      expect(reveal).toHaveBeenCalledTimes(1)
      expect(overlay.pushed()).toMatchObject({ subject: 'Sync', seconds: 5 })
      expect(overlay.pushed()?.id).toEqual(expect.any(String))
    })

    it('registers its answers on the main window only', () => {
      const { overlay } = makeHost()
      overlay.handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({}, { id: 'x' })
      expect(overlay.ipc.assertMainWindow).toHaveBeenCalledTimes(1)
    })

    it('starts nothing when the OS notice was accepted but the overlay never confirmed it', () => {
      setPlatform('darwin')
      const { host, toggleListen } = makeHost()
      host.onEventStart(meeting())
      expect(shown).toHaveLength(1)
      fireCountdown()
      expect(toggleListen).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
    })

    it('starts after the overlay confirmed the countdown', () => {
      const { host, toggleListen, overlay } = makeHost()
      host.onEventStart(meeting())
      overlay.ack()
      fireCountdown()
      expect(toggleListen).toHaveBeenCalledTimes(1)
    })

    it('ignores a confirmation or Cancel for another countdown id', () => {
      const { host, toggleListen, overlay } = makeHost()
      host.onEventStart(meeting())
      overlay.ack('other')
      overlay.cancel('other')
      fireCountdown()
      expect(toggleListen).not.toHaveBeenCalled()
      expect(overlay.ended()).toHaveLength(1)
    })

    it('Cancel in the overlay stops the countdown, tells the overlay it ended and closes the OS notice', () => {
      const { host, toggleListen, overlay } = makeHost()
      host.onEventStart(meeting())
      const os = notice(0)
      overlay.ack()
      const id = overlay.pushed()?.id
      overlay.cancel()
      fireCountdown()
      expect(toggleListen).not.toHaveBeenCalled()
      expect(overlay.ended()).toEqual([{ channel: MEETING_COUNTDOWN_IPC.end, payload: id }])
      expect(os.close).toHaveBeenCalledTimes(1)
    })

    it('closes the OS notice and ends the overlay countdown when the 5 s run out', () => {
      const { host, overlay } = makeHost()
      host.onEventStart(meeting())
      const os = notice(0)
      overlay.ack()
      fireCountdown()
      expect(os.close).toHaveBeenCalledTimes(1)
      expect(overlay.ended()).toHaveLength(1)
    })

    it('closes the OS notice when a manual start replaces the countdown', () => {
      const { host, overlay } = makeHost()
      host.onEventStart(meeting())
      const os = notice(0)
      overlay.ack()
      host.acceptToggle()
      expect(os.close).toHaveBeenCalledTimes(1)
      expect(overlay.ended()).toHaveLength(1)
    })

    it('Cancel on the OS notice also ends the overlay countdown', () => {
      setPlatform('darwin')
      const { host, overlay } = makeHost()
      host.onEventStart(meeting())
      overlay.ack()
      ;(shown[0].onAction as (i: number) => void)(0)
      expect(overlay.ended()).toHaveLength(1)
    })

    it('does not name the meeting on the overlay or the notice while the screen is shared', () => {
      sharing.value = true
      const { host } = makeHost()
      host.onEventStart(meeting())
      expect(shown[0].title).toBe('Recording starts in 5 s')
      expect(JSON.stringify(shown[0])).not.toContain('Sync')
    })

    it('sends no subject to the overlay while the screen is shared', () => {
      sharing.value = true
      const { host, overlay } = makeHost()
      host.onEventStart(meeting())
      expect(overlay.pushed()).toMatchObject({ subject: null, seconds: 5 })
    })
  })

  describe('started notice', () => {
    const startAndConfirm = (host: ReturnType<typeof makeHost>['host'], overlay: ReturnType<typeof makeOverlay>) => {
      host.onEventStart(meeting())
      overlay.ack()
      fireCountdown()
      shown.length = 0
      host.noteListening(true)
    }

    it('names the meeting and offers Stop', () => {
      setPlatform('darwin')
      const { host, overlay } = makeHost()
      startAndConfirm(host, overlay)
      expect(shown[0]).toMatchObject({
        title: 'Métis started recording',
        body: 'Sync. Click to open Métis.',
        actions: [{ text: 'Stop' }]
      })
    })

    it('leaves the meeting subject out while the screen is shared', () => {
      setPlatform('darwin')
      sharing.value = true
      const { host, overlay } = makeHost()
      startAndConfirm(host, overlay)
      expect(shown[0].body).toBe('Click to open Métis.')
      expect(JSON.stringify(shown[0])).not.toContain('Sync')
    })

    it('offers Stop on Windows too', () => {
      setPlatform('win32')
      const { host, overlay } = makeHost()
      startAndConfirm(host, overlay)
      expect(shown[0].actions).toEqual([{ text: 'Stop' }])
    })
  })

  describe('blocked notice copy', () => {
    it.each([
      ['win32', 'Windows Settings'],
      ['darwin', 'System Settings']
    ])('names the right settings app on %s', (platform, name) => {
      setPlatform(platform)
      perms.microphone = 'denied'
      const { host } = makeHost()
      host.onEventStart(meeting())
      expect(String(shown.at(-1)?.body)).toContain(name)
    })
  })
})
