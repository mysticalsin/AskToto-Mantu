import { EventEmitter } from 'node:events'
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
vi.mock('../auth', () => ({ requireAuth: () => true }))
vi.mock('../logger', () => ({ mainLog: { warn: vi.fn() } }))
vi.mock('../quiet-output', () => ({
  isScreenSharing: () => false,
  showQuietNotification: (o: Record<string, unknown>) => {
    shown.push(o)
    return 'allow'
  }
}))
vi.mock('../store', () => ({ getSettings: () => ({ meetingAutoRecord: true, audioSource: 'mic' }) }))

import type { CalendarEvent } from '@shared/ipc'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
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

/** The system power monitor: a lock state main can ask for, and the lifecycle events it emits. */
const makePower = () => {
  const events = new EventEmitter()
  const power = {
    state: 'active',
    getSystemIdleState: vi.fn(() => power.state),
    getSystemIdleTime: vi.fn(() => 0),
    on: vi.fn((event: string, fn: () => void) => void events.on(event, fn)),
    emit: (event: string) => void events.emit(event)
  }
  return power
}

const makeHost = () => {
  const handlers = new Map<string, Handler>()
  const sent: Array<{ channel: string; payload: unknown }> = []
  const sender = new EventEmitter()
  const toggleListen = vi.fn()
  const reveal = vi.fn()
  const power = makePower()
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
    power
  })
  const id = (): string => (sent.find((s) => s.channel === MEETING_COUNTDOWN_IPC.show)?.payload as { id: string }).id
  return {
    host,
    toggleListen,
    reveal,
    power,
    sender,
    pushes: () => sent.filter((s) => s.channel === MEETING_COUNTDOWN_IPC.show).length,
    ended: () => sent.filter((s) => s.channel === MEETING_COUNTDOWN_IPC.end).length,
    ack: () => handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, { id: id() })
  }
}

/** The 5 s notice runs out, unless it was cancelled. */
const fireCountdown = (): void => {
  const due = scheduled.find((t) => t.delayMs === 5_000 && !t.cancelled)
  if (!due) return
  due.cancelled = true
  due.run()
}

afterEach(() => {
  scheduled.length = 0
  shown.length = 0
})

describe('the countdown and a locked or sleeping screen', () => {
  it('shows no countdown while the screen is locked, leaves no notice, and offers the meeting again once unlocked', () => {
    const { host, toggleListen, reveal, power, pushes } = makeHost()
    power.state = 'locked'
    expect(host.onEventStart(meeting())).toBe(false)
    expect(pushes()).toBe(0)
    expect(reveal).not.toHaveBeenCalled()
    expect(shown).toHaveLength(0)
    expect(toggleListen).not.toHaveBeenCalled()
    power.state = 'active'
    expect(host.onEventStart(meeting())).toBe(true)
    expect(pushes()).toBe(1)
  })

  it('asks for the lock state with a 1 s idle threshold', () => {
    const { host, power } = makeHost()
    host.onEventStart(meeting())
    expect(power.getSystemIdleState).toHaveBeenCalledWith(1)
  })

  it('starts nothing when the screen locks before the overlay confirmed the countdown', () => {
    const { host, toggleListen, power, ack, ended } = makeHost()
    host.onEventStart(meeting())
    power.emit('lock-screen')
    ack()
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
    expect(ended()).toBe(1)
  })

  it('starts nothing when the screen locks after the overlay confirmed the countdown', () => {
    const { host, toggleListen, power, ack, ended } = makeHost()
    host.onEventStart(meeting())
    ack()
    power.emit('lock-screen')
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
    expect(ended()).toBe(1)
  })

  it('starts nothing when the machine suspends mid-countdown', () => {
    const { host, toggleListen, power, ack } = makeHost()
    host.onEventStart(meeting())
    ack()
    power.emit('suspend')
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  it('counts a lock or suspend as the owner dismissing the meeting: it is not offered again', () => {
    const { host, power, ack } = makeHost()
    const ev = meeting()
    host.onEventStart(ev)
    ack()
    power.emit('lock-screen')
    expect(host.onEventStart(ev)).toBe(true)
  })

  it('starts nothing when the screen is locked at the 5 s even though no lock event reached main', () => {
    const { host, toggleListen, power, ack } = makeHost()
    host.onEventStart(meeting())
    ack()
    power.state = 'locked'
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  it('registers the lock and suspend hooks once', () => {
    const { power } = makeHost()
    expect(power.on.mock.calls.map((c) => c[0]).sort()).toEqual(['lock-screen', 'suspend'])
  })

  it('still starts when nothing locked the screen', () => {
    const { host, toggleListen, ack } = makeHost()
    host.onEventStart(meeting())
    ack()
    fireCountdown()
    expect(toggleListen).toHaveBeenCalledTimes(1)
  })
})

describe('the overlay that confirmed the countdown is destroyed', () => {
  it('starts nothing when the overlay is recreated mid-countdown', () => {
    const { host, toggleListen, sender, ack } = makeHost()
    host.onEventStart(meeting())
    ack()
    sender.emit('destroyed')
    fireCountdown()
    expect(toggleListen).not.toHaveBeenCalled()
  })

  it('stops watching the destroyed event once the countdown ends', () => {
    const { host, sender, ack } = makeHost()
    host.onEventStart(meeting())
    ack()
    expect(sender.listenerCount('destroyed')).toBe(1)
    fireCountdown()
    expect(sender.listenerCount('destroyed')).toBe(0)
  })
})
