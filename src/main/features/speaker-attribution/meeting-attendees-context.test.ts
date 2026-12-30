import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../../logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn(),
  setAuditActor: vi.fn()
}))

import {
  activeSingleAttendeeName,
  clearActiveMeetingContext,
  extractMeetingAttendees,
  getActiveMeetingContext,
  nameFromEmailAddress,
  normalizeAttendeeDisplayName,
  refreshActiveMeetingAttendees,
  resolveAttendeeName,
  resolveSingleAttendeeForLiveCluster,
  selectActiveCalendarMeeting,
  setActiveMeetingContext
} from './meeting-attendees-context'
import { registerMeetingAttendeesIpc } from '../../ipc/meeting-attendees-ipc'
import { noteCallWindowTitles, noteRecording, pinRecordingInvite } from '../../recording-invite'
import type { CalendarEventWithAttendees } from '../../calendar'
import { IPC } from '@shared/ipc'

const NOW = Date.parse('2026-11-30T14:00:00Z')
const MIN = 60_000

function meeting(over: Partial<CalendarEventWithAttendees> = {}): CalendarEventWithAttendees {
  return {
    subject: 'Product sync',
    startMs: NOW - 5 * MIN,
    endMs: NOW + 25 * MIN,
    allDay: false,
    attendees: [],
    ...over
  }
}

beforeEach(() => {
  clearActiveMeetingContext()
})

afterEach(() => {
  clearActiveMeetingContext()
})

describe('attendee display name normalization and filtering', () => {
  it('flips Last, First names and strips external or company tags', () => {
    expect(normalizeAttendeeDisplayName('Voss, Sera')).toBe('Sera Voss')
    expect(normalizeAttendeeDisplayName('Pell, Orin (External)')).toBe('Orin Pell')
    expect(normalizeAttendeeDisplayName('Voss, Sera (Partner) (External)')).toBe('Sera Voss')
    expect(normalizeAttendeeDisplayName('Jean Dupont - External')).toBe('Jean Dupont')
    expect(normalizeAttendeeDisplayName('Nia Quill [Guest]')).toBe('Nia Quill')
    expect(normalizeAttendeeDisplayName('Conference Room North')).toBeNull()
    expect(normalizeAttendeeDisplayName('Meeting Bot')).toBeNull()
    expect(normalizeAttendeeDisplayName('Speaker 1')).toBeNull()
  })

  it('derives human names from email addresses while rejecting rooms and bots', () => {
    expect(nameFromEmailAddress('sera.voss@acme.test')).toBe('Sera Voss')
    expect(nameFromEmailAddress('orin_pell2@acme.test')).toBe('Orin Pell')
    expect(nameFromEmailAddress('confroom-4a@acme.test')).toBeNull()
    expect(nameFromEmailAddress('noreply@acme.test')).toBeNull()
    expect(nameFromEmailAddress('calendar@acme.test')).toBeNull()
    expect(nameFromEmailAddress('room1@resource.calendar.google.com')).toBeNull()
  })

  it('enriches email-only and short attendee names from Brain people', () => {
    const brain = ['Sera Voss', 'Orin Pell', 'Nia Quill']
    expect(resolveAttendeeName({ email: 's.voss@acme.test' }, brain)).toBe('Sera Voss')
    expect(resolveAttendeeName({ name: 'Orin P', email: 'orin@acme.test' }, brain)).toBe('Orin Pell')
    expect(resolveAttendeeName({ name: 'Room B', email: 'roomb@acme.test', type: 'resource' }, brain)).toBeNull()
  })
})

describe('active calendar meeting selection and attendee extraction', () => {
  it('selects an ongoing or starting meeting running or starting within 5 minutes, and skips cancelled/all-day', () => {
    const chosen = selectActiveCalendarMeeting(
      [
        meeting({ subject: 'All day', allDay: true, startMs: NOW - 60 * MIN, endMs: NOW + 600 * MIN }),
        meeting({ subject: 'Cancelled', isCancelled: true, startMs: NOW, endMs: NOW + 30 * MIN }),
        meeting({ subject: 'Declined', response: 'declined', startMs: NOW, endMs: NOW + 30 * MIN }),
        meeting({ subject: 'Too far', startMs: NOW + 25 * MIN, endMs: NOW + 55 * MIN }),
        meeting({ subject: 'Ended too long ago', startMs: NOW - 60 * MIN, endMs: NOW - 20 * MIN }),
        meeting({
          subject: 'Starting soon',
          startMs: NOW + 4 * MIN,
          endMs: NOW + 34 * MIN,
          attendees: [{ name: 'Nia Quill', email: 'nia.quill@acme.test' }]
        })
      ],
      NOW
    )
    expect(chosen?.subject).toBe('Starting soon')
  })

  it('prefers a currently running meeting over an upcoming one and filters out the operator', () => {
    const result = extractMeetingAttendees({
      nowMs: NOW,
      operatorEmail: 'quinn.host@acme.test',
      operatorNames: ['Quinn Host'],
      brainPeople: ['Sera Voss', 'Orin Pell'],
      events: [
        meeting({
          subject: 'Upcoming later',
          startMs: NOW + 15 * MIN,
          endMs: NOW + 45 * MIN,
          attendees: [{ name: 'Nia Quill', email: 'nia.quill@acme.test' }]
        }),
        meeting({
          subject: 'Running now',
          startMs: NOW - 10 * MIN,
          endMs: NOW + 20 * MIN,
          attendees: [
            { name: 'Host, Quinn', email: 'quinn.host@acme.test' },
            { name: 'Voss, Sera (External)', email: 'sera.voss@partner.test' },
            { email: 'o.pell@partner.test' },
            { name: 'Boardroom 3', email: 'confroom@acme.test', type: 'resource' }
          ]
        })
      ]
    })
    expect(result).toEqual({
      operatorName: 'Quinn Host',
      attendees: ['Sera Voss', 'Orin Pell']
    })
  })

  it('keeps a running solo block ahead of an invite that has not started', () => {
    const result = extractMeetingAttendees({
      nowMs: NOW,
      operatorEmail: 'quinn.host@acme.test',
      operatorNames: ['Quinn Host'],
      events: [
        meeting({
          subject: 'Focus Time',
          startMs: NOW - 30 * MIN,
          endMs: NOW + 60 * MIN,
          attendees: [{ name: 'Quinn Host', email: 'quinn.host@acme.test', type: 'organizer' }]
        }),
        meeting({
          subject: 'Client Sync',
          startMs: NOW + 3 * MIN,
          endMs: NOW + 33 * MIN,
          online: true,
          attendees: [
            { name: 'Quinn Host', email: 'quinn.host@acme.test', type: 'organizer' },
            { name: 'Marie Laurent', email: 'marie.laurent@client.test', type: 'required' }
          ]
        })
      ]
    })
    expect(result).toEqual({
      operatorName: 'Quinn Host',
      attendees: []
    })
  })
})

describe('refreshActiveMeetingAttendees and 1-on-1 safety invariant', () => {
  it('seeds setScreenUserName and setScreenPeople and stores active meeting attendees', async () => {
    const applyScreenUserName = vi.fn()
    const applyScreenPeople = vi.fn()
    const snapshot = await refreshActiveMeetingAttendees({
      now: () => NOW,
      force: true,
      readAuth: () => ({ email: 'quinn.host@acme.test', name: 'Host, Quinn' }),
      readProfileName: () => 'Quinn Host',
      readBrainNames: async () => ['Sera Voss', 'Nia Quill'],
      fetchCalendarEvents: async () => [
        meeting({
          attendees: [{ name: 'Quinn Host', email: 'quinn.host@acme.test' }, { email: 'sera.voss@partner.test' }]
        })
      ],
      applyScreenUserName,
      applyScreenPeople
    })

    expect(snapshot).toEqual({ operatorName: 'Quinn Host', attendees: ['Sera Voss'] })
    expect(getActiveMeetingContext()).toEqual({ operatorName: 'Quinn Host', attendees: ['Sera Voss'] })
    expect(applyScreenUserName).toHaveBeenCalledWith('Quinn Host')
    expect(applyScreenPeople).toHaveBeenCalledWith(['Sera Voss', 'Nia Quill'])
  })

  it('resolves 1-on-1 single attendee only while at most 1 remote cluster exists', () => {
    noteRecording(true, NOW, NOW)
    pinRecordingInvite(NOW, { operatorName: 'Quinn Host', attendees: ['Sera Voss'], subject: 'Product sync' })
    noteCallWindowTitles(['Product sync | Microsoft Teams'])
    setActiveMeetingContext({ operatorName: 'Quinn Host', attendees: ['Sera Voss'] })
    expect(activeSingleAttendeeName()).toBe('Sera Voss')
    expect(resolveSingleAttendeeForLiveCluster('Speaker 1', 1)).toBe('Sera Voss')
    expect(resolveSingleAttendeeForLiveCluster('Speaker 1', 0)).toBe('Sera Voss')
    // Safety invariant: the instant a second voice cluster appears, stop assuming 1-on-1.
    expect(resolveSingleAttendeeForLiveCluster('Speaker 2', 2)).toBeNull()
    expect(resolveSingleAttendeeForLiveCluster('Speaker 1', 2)).toBeNull()

    // Multi-person meetings never trigger 1-on-1 attribution.
    setActiveMeetingContext({ operatorName: 'Quinn Host', attendees: ['Sera Voss', 'Orin Pell'] })
    expect(activeSingleAttendeeName()).toBeNull()
    expect(resolveSingleAttendeeForLiveCluster('Speaker 1', 1)).toBeNull()
    noteRecording(false)
  })
})

describe('invitees asked for by the page after a call', () => {
  /** The handler as the app registers it; the calendar as of now already holds the next meeting. */
  function ask(startedAt?: number): Promise<{ attendees: string[] }> {
    const handlers = new Map<string, (event: unknown, startedAt?: number) => Promise<{ attendees: string[] }>>()
    registerMeetingAttendeesIpc({
      ipcMain: { handle: (channel: string, handler: never) => void handlers.set(channel, handler) },
      assertMainWindow: () => {},
      requireAuth: () => true,
      refreshAttendees: async () => ({ operatorName: null, attendees: ['Orin Pell'] })
    })
    return handlers.get(IPC.meetingActiveAttendees)!(undefined, startedAt)
  }

  it('are those of the invite the recording is booked on, never of the meeting that runs now', async () => {
    const startedAt = NOW + 10 * MIN
    noteRecording(true, startedAt, startedAt)
    pinRecordingInvite(startedAt, { operatorName: null, attendees: ['Sera Voss'], subject: 'Product sync' })
    expect((await ask(startedAt)).attendees).toEqual(['Orin Pell'])
    noteRecording(false)
    expect((await ask(startedAt)).attendees).toEqual(['Sera Voss'])
    // A recording without an invite names nobody.
    expect((await ask(startedAt + 1)).attendees).toEqual([])
  })
})
