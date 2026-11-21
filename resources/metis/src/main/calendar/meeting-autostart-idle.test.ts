import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const scheduled = vi.hoisted(() => [] as Array<{ run: () => void; delayMs: number; cancelled: boolean }>)
const shown = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const protection = vi.hoisted(() => ({ value: true }))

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
vi.mock('../auth', () => ({ requireAuth: () => true }))
vi.mock('../logger', () => ({ mainLog: { warn: vi.fn() } }))
vi.mock('../quiet-output', () => ({
  isScreenSharing: () => false,
  showQuietNotification: (o: Record<string, unknown>) => {
    shown.push(o)
    return 'allow'
  }
}))
vi.mock('../store', () => ({
  getSettings: () => ({ meetingAutoRecord: true, audioSource: 'mic', contentProtection: protection.value })
}))

import type { CalendarEvent } from '@shared/ipc'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
import {
  AUTOSTART_MAX_IDLE_S,
  AUTOSTART_UNSEEN_RETRY_MS,
  LISTENING_START_ENTRY_POINTS,
  createMeetingAutoStart
} from './meeting-autostart'
import { createMeetingAutoStartHost, type MeetingAutoStartHost } from './meeting-autostart-host'

const meeting = (): CalendarEvent => ({
  subject: 'Sync',
  start: new Date().toISOString(),
  end: new Date(Date.now() + 1_800_000).toISOString(),
  allDay: false,
  online: true,
  attendees: 2
})

type Handler = (event: unknown, raw: unknown) => unknown

const makeHost = (over: Partial<MeetingAutoStartHost> = {}) => {
  const handlers = new Map<string, Handler>()
  const sent: Array<{ channel: string; payload: unknown }> = []
  const sender = new EventEmitter()
  const toggleListen = vi.fn()
  const reveal = vi.fn()
  const events = new EventEmitter()
  const power = {
    state: 'active',
    idle: 0,
    getSystemIdleState: vi.fn(() => power.state),
    getSystemIdleTime: vi.fn(() => power.idle),
    on: vi.fn((event: string, fn: () => void) => void events.on(event, fn))
  }
  const host = createMeetingAutoStartHost({
    isRecording: () => false,
    isSpeechLeaseActive: () => false,
    toggleListen,
    reveal,
    surface: () => 'bar',
    ipc: {
      ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) },
      assertMainWindow: vi.fn()
    } as unknown as NonNullable<MeetingAutoStartHost['ipc']>,
    send: (channel, payload) => void sent.push({ channel, payload }),
    power,
    ...over
  })
  const pushes = (): Array<{ id: string; subject: string | null }> =>
    sent
      .filter((s) => s.channel === MEETING_COUNTDOWN_IPC.show)
      .map((s) => s.payload as { id: string; subject: string | null })
  return {
    host,
    toggleListen,
    reveal,
    power,
    sender,
    pushes,
    ack: () => handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, { id: pushes().at(-1)?.id })
  }
}

const due = (delayMs: number): { run: () => void; cancelled: boolean } | undefined =>
  scheduled.find((t) => t.delayMs === delayMs && !t.cancelled)

/** The 5 s notice runs out, unless it was cancelled. */
const fireCountdown = (): void => {
  const t = due(5_000)
  if (!t) return
  t.cancelled = true
  t.run()
}

/** The once-a-second watch of the countdown runs. */
const watchTick = (): void => {
  const t = due(1_000)
  if (!t) return
  t.cancelled = true
  t.run()
}

afterEach(() => {
  scheduled.length = 0
  shown.length = 0
  protection.value = true
})

describe('a seat nobody is using', () => {
  it('allows 2 minutes without keyboard or mouse input, the owner decision', () => {
    expect(AUTOSTART_MAX_IDLE_S).toBe(120)
  })

  it('shows no countdown after 2 minutes idle even though the screen is not locked, and offers the meeting later', () => {
    const { host, toggleListen, reveal, power, pushes } = makeHost()
    power.idle = 120
    expect(host.onEventStart(meeting())).toBe(false)
    expect(pushes()).toHaveLength(0)
    expect(reveal).not.toHaveBeenCalled()
    expect(shown).toHaveLength(0)
    expect(toggleListen).not.toHaveBeenCalled()
    power.idle = 3
    expect(host.onEventStart(meeting())).toBe(true)
    expect(pushes()).toHaveLength(1)
  })

  it('goes ahead for a seat that was used a moment ago', () => {
    const { host, toggleListen, power, ack } = makeHost()
    power.idle = 119
    host.onEventStart(meeting())
    ack()
    fireCountdown()
    expect(toggleListen).toHaveBeenCalledTimes(1)
  })

  it('ends the countdown as a Cancel when the idle time crosses 2 minutes during it', () => {
    const { host, toggleListen, power, ack } = makeHost()
    const ev = meeting()
    host.onEventStart(ev)
    ack()
    power.idle = 120
    watchTick()
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
    expect(host.onEventStart(ev)).toBe(true)
  })

  it('starts nothing when the idle time crossed 2 minutes between the last watch and the 5 s', () => {
    const { host, toggleListen, power, ack } = makeHost()
    host.onEventStart(meeting())
    ack()
    power.idle = 130
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })
})

describe('a countdown the overlay never confirmed', () => {
  const unseenMiss = (h: ReturnType<typeof makeHost>): void => {
    h.host.onEventStart(meeting())
    watchTick()
  }

  it('tells the owner once and is offered again by itself, one time', () => {
    const h = makeHost()
    unseenMiss(h)
    expect(shown.filter((n) => n.title === 'Métis did not record this meeting')).toHaveLength(1)
    expect(h.pushes()).toHaveLength(1)
    const retry = due(AUTOSTART_UNSEEN_RETRY_MS)
    expect(retry).toBeDefined()
    if (retry) retry.cancelled = true
    retry?.run()
    expect(h.pushes()).toHaveLength(2)
    watchTick()
    expect(shown.filter((n) => n.title === 'Métis did not record this meeting')).toHaveLength(1)
    expect(due(AUTOSTART_UNSEEN_RETRY_MS)).toBeUndefined()
    expect(h.toggleListen).not.toHaveBeenCalled()
  })

  it('records the retried meeting when the overlay confirms it', () => {
    const h = makeHost()
    unseenMiss(h)
    due(AUTOSTART_UNSEEN_RETRY_MS)?.run()
    h.ack()
    fireCountdown()
    expect(h.toggleListen).toHaveBeenCalledTimes(1)
  })

  it('reports a countdown that could not be reached as not taken, so the poll offers it again', () => {
    const h = makeHost({ surface: () => 'hidden' })
    expect(h.host.onEventStart(meeting())).toBe(false)
  })
})

describe('what an OS notification and the overlay say about the meeting', () => {
  it('names the meeting on the overlay only while content protection hides it from captures', () => {
    const on = makeHost()
    on.host.onEventStart(meeting())
    expect(on.pushes()[0]?.subject).toBe('Sync')
    scheduled.length = 0
    protection.value = false
    const off = makeHost()
    off.host.onEventStart(meeting())
    expect(off.pushes()[0]?.subject).toBeNull()
  })

  it('carries no subject in the countdown, started or not-shown notice', () => {
    const h = makeHost()
    h.host.onEventStart(meeting())
    h.ack()
    fireCountdown()
    h.host.noteListening(true)
    const again = makeHost()
    again.host.onEventStart(meeting())
    watchTick()
    expect(shown.length).toBeGreaterThanOrEqual(3)
    expect(shown.map((n) => n.title)).toEqual(
      expect.arrayContaining([
        'Recording starts in 5 s',
        'Métis started recording',
        'Métis did not record this meeting'
      ])
    )
    expect(JSON.stringify(shown)).not.toContain('Sync')
  })
})

describe('every way a recording can start without this module', () => {
  it('is listed', () => {
    expect(LISTENING_START_ENTRY_POINTS).toEqual(['acceptToggle', 'noteStartRequested'])
  })

  it.each(['acceptToggle', 'noteStartRequested'] as const)('%s takes over from a late auto start', (entry) => {
    const notifyStarted = vi.fn()
    const ctl = createMeetingAutoStart({
      now: Date.now,
      enabled: () => true,
      isRecording: () => false,
      isSpeechLeaseActive: () => false,
      permissions: () => ({ microphone: 'granted', screenRecording: 'granted', needsScreen: false }),
      start: () => {},
      stop: () => {},
      schedule: (run, delayMs) => {
        const t = { run, delayMs, cancelled: false }
        scheduled.push(t)
        return () => {
          t.cancelled = true
        }
      },
      notifyStarted,
      notifyBlocked: () => {},
      warn: () => {}
    })
    ctl.onEventStart(meeting())
    ctl.noteDelivered()
    due(15_000)?.run()
    ctl[entry]()
    ctl.noteRecording()
    expect(notifyStarted).not.toHaveBeenCalled()
  })
})
