import { EventEmitter } from 'node:events'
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
const protection = vi.hoisted(() => ({ value: true }))
vi.mock('../store', () => ({
  getSettings: () => ({ meetingAutoRecord: true, audioSource: 'mic', contentProtection: protection.value })
}))

import type { CalendarEvent } from '@shared/ipc'
import { MEETING_COUNTDOWN_IPC, MEETING_COUNTDOWN_STALE_MS } from '@shared/meeting-countdown'
import { QA_MEETING_COUNTDOWN_CHANNEL } from '../ipc/meeting-countdown-qa'
import { latchOverlayDismissal } from './countdown-dismissal'
import { AUTOSTART_CONFIRM_MS } from './meeting-autostart'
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
type Pushed = { id: string; subject: string | null; seconds: number; endsAt: number }
/** The overlay: records what main pushes and answers over the fake ipc, as the renderer would. */
const makeOverlay = () => {
  const handlers = new Map<string, Handler>()
  const sent: Array<{ channel: string; payload: unknown }> = []
  // The overlay's web contents: its crashes and reloads are events on it.
  const sender = new EventEmitter()
  return {
    handlers,
    sent,
    sender,
    ipc: {
      ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) },
      assertMainWindow: vi.fn()
    } as unknown as NonNullable<MeetingAutoStartHost['ipc']>,
    send: (channel: string, payload: unknown) => void sent.push({ channel, payload }),
    pushed: () => sent.find((s) => s.channel === MEETING_COUNTDOWN_IPC.show)?.payload as Pushed | undefined,
    ended: () => sent.filter((s) => s.channel === MEETING_COUNTDOWN_IPC.end),
    /** The renderer rendered the countdown. */
    ack: (id?: string) => handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, { id: id ?? makeOverlayId(sent) }),
    cancel: (id?: string) => handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({}, { id: id ?? makeOverlayId(sent) }),
    /** The renderer reports the document hidden after it confirmed the countdown. */
    hidden: (id?: string) => handlers.get(MEETING_COUNTDOWN_IPC.hidden)?.({}, { id: id ?? makeOverlayId(sent) })
  }
}
/** The countdown pin of the overlay surface, as the right-edge session holds it. */
const makePin = () => {
  const pin = {
    on: false,
    hold: vi.fn((on: boolean) => {
      pin.on = on
    }),
    held: () => pin.on
  }
  return pin
}
const makeOverlayId = (sent: Array<{ channel: string; payload: unknown }>): string =>
  (sent.find((s) => s.channel === MEETING_COUNTDOWN_IPC.show)?.payload as { id: string }).id

const makeHost = (toggleListen = vi.fn(), over: Partial<MeetingAutoStartHost> = {}) => {
  const overlay = makeOverlay()
  const reveal = vi.fn()
  const pin = makePin()
  return {
    toggleListen,
    overlay,
    reveal,
    pin,
    host: createMeetingAutoStartHost({
      isRecording: () => false,
      isSpeechLeaseActive: () => false,
      toggleListen,
      reveal,
      surface: () => 'bar',
      ipc: overlay.ipc,
      send: overlay.send,
      pin,
      ...over
    })
  }
}

/** The 5 s notice runs out, unless Cancel already cancelled its timer. */
const fireCountdown = (): void => {
  const due = scheduled.find((t) => t.delayMs === 5_000 && !t.cancelled)
  if (!due) return
  due.cancelled = true
  due.run()
}

/** The notices that say no countdown could be shown. */
const notShownNotices = (): Array<Record<string, unknown>> =>
  shown.filter((n) => n.title === 'Métis did not record this meeting')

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
  protection.value = true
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
      title: 'Recording starts in 5 s',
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

  it('Windows names no button on the notice: it says to click it, and the click cancels', () => {
    setPlatform('win32')
    const { host, toggleListen, overlay } = makeHost()
    host.onEventStart(meeting())
    overlay.ack()
    expect(shown[0].actions).toBeUndefined()
    expect(String(shown[0].body)).toContain('Click to cancel')
    expect(String(shown[0].body)).not.toContain('Press Cancel')
    ;(shown[0].onClick as () => void)()
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  it('where there are no buttons the notice says to click it, and the click cancels', () => {
    setPlatform('linux')
    const { host, toggleListen, overlay } = makeHost()
    host.onEventStart(meeting())
    overlay.ack()
    expect(shown[0].title).toBe('Recording starts in 5 s')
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
      surface: () => 'bar',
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
      overlay.handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender: overlay.sender }, { id: 'x' })
      expect(overlay.ipc.assertMainWindow).toHaveBeenCalledTimes(1)
    })

    it('sends the end time of the countdown by the main clock', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(1_700_000_000_000)
      try {
        const { host, overlay } = makeHost()
        host.onEventStart(meeting())
        expect(overlay.pushed()?.endsAt).toBe(1_700_000_005_000)
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not leave Settings: with the Settings surface showing it reveals nothing and still counts down', () => {
      const { host, toggleListen, overlay, reveal } = makeHost(undefined, { surface: () => 'settings' })
      host.onEventStart(meeting())
      expect(reveal).not.toHaveBeenCalled()
      expect(overlay.pushed()).toMatchObject({ subject: 'Sync', seconds: 5 })
      overlay.ack()
      fireCountdown()
      expect(toggleListen).toHaveBeenCalledTimes(1)
    })

    it('does not count on an overlay that is still hidden after the reveal: nothing starts, one notice says so', () => {
      const { host, toggleListen, overlay, reveal } = makeHost(undefined, { surface: () => 'hidden' })
      host.onEventStart(meeting())
      expect(reveal).toHaveBeenCalledTimes(1)
      expect(overlay.pushed()).toBeUndefined()
      fireCountdown()
      expect(toggleListen).not.toHaveBeenCalled()
      expect(notShownNotices()).toHaveLength(1)
    })

    it('starts nothing when the overlay reloads or crashes after it confirmed the countdown', () => {
      for (const lose of [
        (s: EventEmitter) => s.emit('render-process-gone', {}, { reason: 'crashed' }),
        (s: EventEmitter) => s.emit('did-start-navigation', {}, 'file:///index.html', false, true)
      ]) {
        scheduled.length = 0
        const { host, toggleListen, overlay } = makeHost()
        host.onEventStart(meeting())
        overlay.ack()
        lose(overlay.sender)
        fireCountdown()
        expect(toggleListen).not.toHaveBeenCalled()
      }
    })

    it('offers no QA trigger channel outside the QA identity build', () => {
      const { overlay } = makeHost()
      expect(overlay.handlers.has(QA_MEETING_COUNTDOWN_CHANNEL)).toBe(false)
    })

    describe('the countdown pin', () => {
      it('holds the overlay pinned from the shown countdown until it ends', () => {
        const { host, overlay, pin } = makeHost()
        expect(pin.on).toBe(false)
        host.onEventStart(meeting())
        expect(pin.on).toBe(true)
        overlay.ack()
        fireCountdown()
        expect(pin.on).toBe(false)
      })

      it('releases the pin when Cancel or a manual start ends it', () => {
        const cancelled = makeHost()
        cancelled.host.onEventStart(meeting())
        cancelled.overlay.ack()
        cancelled.overlay.cancel()
        expect(cancelled.pin.on).toBe(false)
        const manual = makeHost()
        manual.host.onEventStart(meeting())
        manual.host.acceptToggle()
        expect(manual.pin.on).toBe(false)
      })

      it('never pins an overlay that is still hidden after the reveal', () => {
        const { host, pin } = makeHost(undefined, { surface: () => 'hidden' })
        host.onEventStart(meeting())
        expect(pin.on).toBe(false)
      })

      it('starts nothing when the overlay was hidden after it confirmed the countdown', () => {
        let surface: 'bar' | 'hidden' = 'bar'
        const { host, toggleListen, overlay } = makeHost(undefined, { surface: () => surface })
        host.onEventStart(meeting())
        overlay.ack()
        surface = 'hidden'
        fireCountdown()
        expect(toggleListen).not.toHaveBeenCalled()
      })

      it('starts nothing when an explicit Hide released the pin in the last second', () => {
        const { host, toggleListen, overlay, pin } = makeHost()
        host.onEventStart(meeting())
        overlay.ack()
        pin.on = false
        fireCountdown()
        expect(toggleListen).not.toHaveBeenCalled()
        expect(notShownNotices()).toHaveLength(0)
      })

      it('starts nothing when the overlay reports its document hidden after the confirmation', () => {
        const { host, toggleListen, overlay } = makeHost()
        host.onEventStart(meeting())
        overlay.ack()
        overlay.hidden()
        fireCountdown()
        expect(toggleListen).not.toHaveBeenCalled()
        expect(notShownNotices()).toHaveLength(0)
      })

      it('ignores a hidden report for another countdown id', () => {
        const { host, toggleListen, overlay } = makeHost()
        host.onEventStart(meeting())
        overlay.ack()
        overlay.hidden('other')
        fireCountdown()
        expect(toggleListen).toHaveBeenCalledTimes(1)
      })

      it('keeps a countdown that stays shown running to the start', () => {
        const { host, toggleListen, overlay } = makeHost()
        host.onEventStart(meeting())
        overlay.ack()
        fireCountdown()
        expect(toggleListen).toHaveBeenCalledTimes(1)
      })
    })

    describe('the window latch', () => {
      /** The overlay window with the latch wired the way createWindow wires it. */
      const withWindow = () => {
        const h = makeHost()
        const win = new EventEmitter()
        const state = { resting: false }
        latchOverlayDismissal(win, { rested: () => state.resting, dismissed: () => h.host.noteCountdownHidden() })
        return { ...h, win, state }
      }
      const paths: Array<[string, 'hide' | 'resize' | 'move', boolean]> = [
        ['the top-center toggle hides the window', 'hide', false],
        ['the renderer Hide hides the window', 'hide', false],
        ['the window collapses to the pill', 'resize', true],
        ['closing Settings parks the window', 'resize', true],
        ['a layout change parks the window', 'move', true]
      ]

      it.each(paths)('starts nothing when %s and it shows again before the next check', (_n, event, rested) => {
        const { host, toggleListen, overlay, win, state, pin } = withWindow()
        host.onEventStart(meeting())
        overlay.ack()
        state.resting = rested
        win.emit(event)
        state.resting = false
        fireCountdown()
        expect(toggleListen).not.toHaveBeenCalled()
        expect(notShownNotices()).toHaveLength(0)
        expect(pin.on).toBe(false)
      })

      it('starts nothing when the window is minimized and restored between two checks', () => {
        const { host, toggleListen, overlay, win } = withWindow()
        host.onEventStart(meeting())
        overlay.ack()
        win.emit('minimize')
        fireCountdown()
        expect(toggleListen).not.toHaveBeenCalled()
      })

      it('does not cancel the countdown with the hide that came before the overlay confirmed it', () => {
        const { host, toggleListen, overlay, win } = withWindow()
        host.onEventStart(meeting())
        win.emit('hide')
        overlay.ack()
        fireCountdown()
        expect(toggleListen).toHaveBeenCalledTimes(1)
      })

      it('lets a window that only moves or resizes while open run the countdown to the start', () => {
        const { host, toggleListen, overlay, win } = withWindow()
        host.onEventStart(meeting())
        overlay.ack()
        win.emit('resize')
        win.emit('move')
        fireCountdown()
        expect(toggleListen).toHaveBeenCalledTimes(1)
      })
    })

    describe('every manual start goes through acceptToggle or noteStartRequested', () => {
      /** An auto start delivered but not active at the deadline: it is late, and no clock limit applies to it. */
      const lateStart = () => {
        const state = { recording: false }
        const h = makeHost(undefined, { isRecording: () => state.recording })
        const ev = meeting()
        h.host.onEventStart(ev)
        h.overlay.ack()
        fireCountdown()
        h.host.noteDelivered()
        // The last one: the start's own wait, scheduled after the one that forgets the ended countdown.
        scheduled
          .filter((t) => t.delayMs === AUTOSTART_CONFIRM_MS && !t.cancelled)
          .at(-1)
          ?.run()
        return { ...h, ev, state }
      }
      const startedNotices = (): unknown[] => shown.filter((n) => n.title === 'Métis started recording')
      const takeovers: Array<[string, (h: ReturnType<typeof lateStart>) => void]> = [
        ['the record shortcut', (h) => void h.host.acceptToggle()],
        ['the renderer', (h) => h.host.noteStartRequested()]
      ]

      it('announces a late auto start that nobody took over, however long it took', () => {
        const h = lateStart()
        h.state.recording = true
        h.host.noteListening(true)
        expect(startedNotices()).toHaveLength(1)
      })

      it.each(takeovers)('%s starting a recording drops the late auto start: no notice, no stop', (_n, take) => {
        const h = lateStart()
        take(h)
        h.state.recording = true
        h.host.noteListening(true)
        h.host.stopIfAuto(`${h.ev.subject}@${h.ev.start}`)
        expect(startedNotices()).toHaveLength(0)
        expect(h.toggleListen).toHaveBeenCalledTimes(1)
      })

      it('keeps the overlay and the controller on the same confirmation window', () => {
        expect(MEETING_COUNTDOWN_STALE_MS).toBe(AUTOSTART_CONFIRM_MS)
      })
    })

    describe('the overlay watch', () => {
      it('attaches only for the confirmation of the countdown on screen', () => {
        const { host, overlay } = makeHost()
        host.onEventStart(meeting())
        overlay.ack('stale')
        expect(overlay.sender.listenerCount('render-process-gone')).toBe(0)
        overlay.ack()
        expect(overlay.sender.listenerCount('render-process-gone')).toBe(1)
      })

      it('is removed when the countdown ends, for every way it ends', () => {
        const ends: Array<(h: ReturnType<typeof makeHost>) => void> = [
          (h) => h.overlay.cancel(),
          () => fireCountdown(),
          (h) => void h.host.acceptToggle()
        ]
        for (const end of ends) {
          scheduled.length = 0
          const h = makeHost()
          h.host.onEventStart(meeting())
          h.overlay.ack()
          expect(h.overlay.sender.listenerCount('render-process-gone')).toBe(1)
          end(h)
          expect(h.overlay.sender.listenerCount('render-process-gone')).toBe(0)
          expect(h.overlay.sender.listenerCount('did-start-navigation')).toBe(0)
        }
      })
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

  describe('a countdown the owner could not see', () => {
    it('does not mark the meeting handled: the next poll offers it again, with one notice in all', () => {
      const { host, toggleListen, overlay } = makeHost()
      const poll = meeting()
      host.onEventStart(poll)
      fireCountdown()
      expect(toggleListen).not.toHaveBeenCalled()
      expect(notShownNotices()).toHaveLength(1)
      expect(JSON.stringify(notShownNotices()[0])).not.toContain('Sync')
      host.onEventStart(poll)
      expect(overlay.sent.filter((s) => s.channel === MEETING_COUNTDOWN_IPC.show)).toHaveLength(2)
      fireCountdown()
      expect(notShownNotices()).toHaveLength(1)
    })

    it('leaves the meeting out of the notice while the screen is shared', () => {
      sharing.value = true
      const { host } = makeHost()
      host.onEventStart(meeting())
      fireCountdown()
      expect(notShownNotices()).toHaveLength(1)
      expect(JSON.stringify(notShownNotices()[0])).not.toContain('Sync')
    })
  })

  describe('Cancel from the overlay after the 5 s ran out', () => {
    const recordingHost = () => {
      let recording = false
      const toggleListen = vi.fn(() => {
        recording = !recording
      })
      return makeHost(toggleListen, { isRecording: () => recording })
    }
    const startAndRunOut = (h: ReturnType<typeof recordingHost>): string => {
      h.host.onEventStart(meeting())
      h.overlay.ack()
      const id = h.overlay.pushed()?.id as string
      fireCountdown()
      return id
    }

    it('reaches the recording it started: it ends it once it is active, with no started notice', () => {
      const h = recordingHost()
      const id = startAndRunOut(h)
      h.overlay.cancel(id)
      shown.length = 0
      h.host.noteListening(true)
      expect(h.toggleListen).toHaveBeenCalledTimes(2)
      expect(shown.some((n) => n.title === 'Métis started recording')).toBe(false)
    })

    it('is ignored once its 15 s are over', () => {
      const h = recordingHost()
      const id = startAndRunOut(h)
      scheduled.filter((t) => t.delayMs === 15_000)[0]?.run()
      h.host.noteListening(true)
      h.overlay.cancel(id)
      expect(h.toggleListen).toHaveBeenCalledTimes(1)
    })

    it('ignores another countdown id', () => {
      const h = recordingHost()
      startAndRunOut(h)
      h.overlay.cancel('other')
      h.host.noteListening(true)
      expect(h.toggleListen).toHaveBeenCalledTimes(1)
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
        body: 'Click to open Métis.',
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

    it('offers no Stop on Windows: the notice says nothing about it', () => {
      setPlatform('win32')
      const { host, overlay } = makeHost()
      startAndConfirm(host, overlay)
      expect(shown[0].actions).toBeUndefined()
      expect(String(shown[0].body)).not.toContain('Stop')
    })

    it('keeps a reference to the notice so its Stop handler survives, and drops it when the recording stops', () => {
      setPlatform('darwin')
      const { host, overlay } = makeHost()
      startAndConfirm(host, overlay)
      expect(shown[0].onCreated).toEqual(expect.any(Function))
      const created = { close: vi.fn() }
      ;(shown[0].onCreated as (n: { close: () => void }) => void)(created)
      expect(created.close).not.toHaveBeenCalled()
      host.noteListening(false)
      expect(created.close).toHaveBeenCalledTimes(1)
      host.noteListening(false)
      expect(created.close).toHaveBeenCalledTimes(1)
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
