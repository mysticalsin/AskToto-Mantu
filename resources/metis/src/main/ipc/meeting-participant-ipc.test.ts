import { describe, expect, it, vi } from 'vitest'
import { MEETING_PARTICIPANT_IPC } from '@shared/meeting-participant/ipc'
import {
  MEETING_PARTICIPANT_SIGNED_OUT,
  registerMeetingParticipantIpc,
  type MeetingParticipantIpcService
} from './meeting-participant-ipc'

type Handler = (event: unknown, raw?: unknown) => unknown
const KEY = `m1:${'A'.repeat(43)}`

function register(over: { requireAuth?: () => boolean; assertMainWindow?: () => void } = {}) {
  const handlers = new Map<string, Handler>()
  const model = { optedIn: true, available: true, indicator: 'none' as const, identityRequired: false, entries: [] }
  const service: MeetingParticipantIpcService = {
    readModel: vi.fn(() => model),
    register: vi.fn(async () => ({
      ok: true as const,
      meetingKey: KEY,
      role: 'standby' as const,
      state: 'scheduled' as const
    })),
    withdraw: vi.fn(async () => ({ ok: true as const })),
    deleteMeeting: vi.fn(async () => ({ ok: true as const }))
  }
  const assertMainWindow = vi.fn(over.assertMainWindow ?? (() => undefined))
  registerMeetingParticipantIpc({
    ipcMain: { handle: (channel: string, fn: Handler) => void handlers.set(channel, fn) } as never,
    assertMainWindow,
    requireAuth: over.requireAuth ?? (() => true),
    service
  })
  return { handlers, service, assertMainWindow, model }
}

const validRegister = {
  joinUrl: 'https://meet.google.com/abc-defg-hij',
  isOrganizer: false,
  displayName: 'Ada Example'
}

describe('meeting participant IPC (CAP-41)', () => {
  it('registers exactly the four channels', () => {
    expect([...register().handlers.keys()].sort()).toEqual(Object.values(MEETING_PARTICIPANT_IPC).sort())
  })

  it('every channel asserts the main window before anything else and refuses other senders', async () => {
    const t = register({
      assertMainWindow: () => {
        throw new Error('IPC denied')
      }
    })
    const payloads: Record<string, unknown> = {
      [MEETING_PARTICIPANT_IPC.readModel]: undefined,
      [MEETING_PARTICIPANT_IPC.register]: validRegister,
      [MEETING_PARTICIPANT_IPC.withdraw]: { meetingKey: KEY },
      [MEETING_PARTICIPANT_IPC.deleteMeeting]: { meetingKey: KEY }
    }
    for (const channel of Object.values(MEETING_PARTICIPANT_IPC)) {
      await expect(Promise.resolve().then(() => t.handlers.get(channel)?.({}, payloads[channel]))).rejects.toThrow(
        'IPC denied'
      )
    }
    expect(t.service.readModel).not.toHaveBeenCalled()
    expect(t.service.register).not.toHaveBeenCalled()
    expect(t.service.withdraw).not.toHaveBeenCalled()
    expect(t.service.deleteMeeting).not.toHaveBeenCalled()
  })

  it('a signed-out window sees nothing and can do nothing', async () => {
    const t = register({ requireAuth: () => false })
    expect(t.handlers.get(MEETING_PARTICIPANT_IPC.readModel)?.({})).toEqual(MEETING_PARTICIPANT_SIGNED_OUT)
    expect(await t.handlers.get(MEETING_PARTICIPANT_IPC.register)?.({}, validRegister)).toEqual({
      ok: false,
      reason: 'unavailable'
    })
    expect(await t.handlers.get(MEETING_PARTICIPANT_IPC.withdraw)?.({}, { meetingKey: KEY })).toEqual({
      ok: false,
      reason: 'unavailable'
    })
    expect(t.service.register).not.toHaveBeenCalled()
  })

  it('returns the read model, and a read with a payload is refused', () => {
    const t = register()
    expect(t.handlers.get(MEETING_PARTICIPANT_IPC.readModel)?.({})).toBe(t.model)
    expect(t.handlers.get(MEETING_PARTICIPANT_IPC.readModel)?.({}, { x: 1 })).toEqual(MEETING_PARTICIPANT_SIGNED_OUT)
  })

  it('validates payloads strictly: no consent or delivery from the renderer, no unknown keys', async () => {
    const t = register()
    const reg = t.handlers.get(MEETING_PARTICIPANT_IPC.register)!
    expect(await reg({}, { ...validRegister, optIn: true })).toEqual({ ok: false, reason: 'invalid' })
    expect(await reg({}, { ...validRegister, delivery: 'email' })).toEqual({ ok: false, reason: 'invalid' })
    expect(await reg({}, { ...validRegister, displayName: '   ' })).toEqual({ ok: false, reason: 'invalid' })
    expect(await reg({}, { ...validRegister, joinUrl: 'x'.repeat(3000) })).toEqual({ ok: false, reason: 'invalid' })
    expect(await reg({}, 'nope')).toEqual({ ok: false, reason: 'invalid' })
    expect(t.service.register).not.toHaveBeenCalled()
    expect(await reg({}, validRegister)).toMatchObject({ ok: true, meetingKey: KEY })
    expect(t.service.register).toHaveBeenCalledWith(validRegister)
    for (const channel of [MEETING_PARTICIPANT_IPC.withdraw, MEETING_PARTICIPANT_IPC.deleteMeeting]) {
      const h = t.handlers.get(channel)!
      expect(await h({}, { meetingKey: 'm1:short' })).toEqual({ ok: false, reason: 'invalid' })
      expect(await h({}, { meetingKey: KEY, extra: 1 })).toEqual({ ok: false, reason: 'invalid' })
      expect(await h({}, { meetingKey: KEY })).toEqual({ ok: true })
    }
    expect(t.service.withdraw).toHaveBeenCalledWith(KEY)
    expect(t.service.deleteMeeting).toHaveBeenCalledWith(KEY)
  })
})
