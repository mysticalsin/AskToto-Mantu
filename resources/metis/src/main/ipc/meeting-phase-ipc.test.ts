import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { InputSessionAuthority } from '../input-session-authority'
import { registerMeetingPhaseIpc, type MeetingPhaseIpcDependencies } from './meeting-phase-ipc'

type Handler = (event: IpcMainInvokeEvent, raw?: unknown) => unknown

function event(): IpcMainInvokeEvent {
  return { sender: { id: 3 }, senderFrame: { parent: null } } as unknown as IpcMainInvokeEvent
}

function setup(overrides: Partial<MeetingPhaseIpcDependencies> = {}) {
  const handlers = new Map<string, Handler>()
  const authority = new InputSessionAuthority()
  const requireAuth = vi.fn(() => true)
  const deps: MeetingPhaseIpcDependencies = {
    ipcMain: {
      handle: (channel: string, handler: unknown) => {
        handlers.set(channel, handler as Handler)
      }
    } as unknown as Pick<IpcMain, 'handle'>,
    assertMainWindow: vi.fn(),
    requireAuth,
    authority,
    acceptTransition: vi.fn(() => true),
    consumeMeetingStartActivation: vi.fn(() => true),
    setListeningActive: vi.fn(),
    setTrayRecording: vi.fn(),
    setRecordingPowerSaveBlock: vi.fn(),
    onMeetingStart: vi.fn(),
    releaseParakeet: vi.fn(async () => undefined),
    releaseSpeakerEmbedding: vi.fn(async () => undefined),
    ...overrides
  }
  registerMeetingPhaseIpc(deps)
  const handler = (channel: string): Handler => {
    const found = handlers.get(channel)
    if (!found) throw new Error(`missing handler ${channel}`)
    return found
  }
  return { deps, authority, handler, requireAuth }
}

describe('meeting phase IPC', () => {
  it('registers listening state, phase get, and phase transition', () => {
    const { handler } = setup()
    expect(handler(IPC.listeningState)).toEqual(expect.any(Function))
    expect(handler(IPC.meetingPhaseGet)).toEqual(expect.any(Function))
    expect(handler(IPC.meetingPhaseTransition)).toEqual(expect.any(Function))
  })

  it('get returns the snapshot only after the main window and auth gates', () => {
    const { handler, deps, authority, requireAuth } = setup()
    authority.reserveMeeting(9)
    expect(handler(IPC.meetingPhaseGet)(event())).toMatchObject({ phase: 'admitting', startedAt: 9 })
    expect(deps.assertMainWindow).toHaveBeenCalled()
    requireAuth.mockReturnValue(false)
    expect(handler(IPC.meetingPhaseGet)(event())).toBeNull()
  })

  it('refuses an unauthenticated or malformed transition before touching the phase', () => {
    const { handler, authority, requireAuth } = setup()
    authority.reserveMeeting(9)
    authority.markMeetingCapturing(9)
    requireAuth.mockReturnValue(false)
    expect(handler(IPC.meetingPhaseTransition)(event(), { action: 'pause', startedAt: 9 })).toBe(false)
    expect(authority.meetingPhase).toBe('capturing')
    requireAuth.mockReturnValue(true)
    const malformed = [
      null,
      {},
      { action: 'pause' },
      { action: 'nope', startedAt: 9 },
      { action: 'pause', startedAt: 0 }
    ]
    for (const payload of malformed) {
      expect(handler(IPC.meetingPhaseTransition)(event(), payload)).toBe(false)
    }
    expect(authority.meetingPhase).toBe('capturing')
  })

  it('assertMainWindow runs before auth and before a transition', () => {
    const order: string[] = []
    const { handler } = setup({
      assertMainWindow: vi.fn(() => {
        order.push('assert')
        throw new Error('wrong-window')
      }),
      requireAuth: vi.fn(() => {
        order.push('auth')
        return true
      })
    })
    const run = () => handler(IPC.meetingPhaseTransition)(event(), { action: 'reset', startedAt: null })
    expect(run).toThrow(/wrong-window/)
    expect(order).toEqual(['assert'])
  })

  it('a valid pause moves the authority and a reset is refused until drained', () => {
    const { handler, authority } = setup()
    authority.reserveMeeting(11)
    authority.markMeetingCapturing(11)
    expect(handler(IPC.meetingPhaseTransition)(event(), { action: 'pause', startedAt: 11 })).toBe(true)
    expect(authority.meetingPhase).toBe('paused')
    expect(handler(IPC.meetingPhaseTransition)(event(), { action: 'reset', startedAt: null })).toBe(false)
    expect(authority.meetingPhase).toBe('paused')
  })

  it('listening state still requires auth before the transition', async () => {
    const { handler, deps, requireAuth } = setup()
    requireAuth.mockReturnValue(false)
    await expect(handler(IPC.listeningState)(event(), { on: true, startedAt: 3 })).resolves.toBe(false)
    expect(deps.acceptTransition).not.toHaveBeenCalled()
    expect(deps.setListeningActive).not.toHaveBeenCalled()
  })

  it('warms the listen path only after an accepted start, and notes the stop', async () => {
    const warmListenPath = vi.fn()
    const noteListeningStopped = vi.fn()
    const { handler, requireAuth } = setup({
      warmListenPath,
      noteListeningStopped
    } as Partial<MeetingPhaseIpcDependencies>)
    requireAuth.mockReturnValueOnce(false)
    await expect(handler(IPC.listeningState)(event(), { on: true, startedAt: 4 })).resolves.toBe(false)
    expect(warmListenPath).not.toHaveBeenCalled()
    await expect(handler(IPC.listeningState)(event(), { on: true, startedAt: 4 })).resolves.toBe(true)
    expect(warmListenPath).toHaveBeenCalledOnce()
    await expect(handler(IPC.listeningState)(event(), { on: false, startedAt: 4 })).resolves.toBe(true)
    expect(noteListeningStopped).toHaveBeenCalledOnce()
  })

  it('notes the stop once when helper release rejects', async () => {
    const noteListeningStopped = vi.fn()
    const { handler, deps } = setup({
      noteListeningStopped,
      releaseParakeet: vi.fn(async () => {
        expect(noteListeningStopped).toHaveBeenCalledOnce()
        throw new Error('helper stuck')
      })
    })
    await expect(handler(IPC.listeningState)(event(), { on: false, startedAt: 4 })).rejects.toThrow(/helper stuck/)
    expect(noteListeningStopped).toHaveBeenCalledOnce()
    expect(deps.setListeningActive).toHaveBeenCalledWith(false)
    expect(deps.releaseSpeakerEmbedding).toHaveBeenCalledOnce()
  })

  it('does not note a stop when the window gate throws', async () => {
    const noteListeningStopped = vi.fn()
    const { handler, deps } = setup({
      noteListeningStopped,
      assertMainWindow: vi.fn(() => {
        throw new Error('wrong-window')
      })
    })
    await expect(handler(IPC.listeningState)(event(), { on: false, startedAt: 4 })).rejects.toThrow(/wrong-window/)
    expect(noteListeningStopped).not.toHaveBeenCalled()
    expect(deps.setListeningActive).not.toHaveBeenCalled()
    expect(deps.releaseParakeet).not.toHaveBeenCalled()
  })

  it('forwards one accepted Listen stop to onMeetingStop and ignores a start', async () => {
    const onMeetingStop = vi.fn(() => new Promise(() => undefined))
    const { handler } = setup({ onMeetingStop })
    await expect(handler(IPC.listeningState)(event(), { on: true, startedAt: 8 })).resolves.toBe(true)
    expect(onMeetingStop).not.toHaveBeenCalled()
    await expect(handler(IPC.listeningState)(event(), { on: false, startedAt: 8 })).resolves.toBe(true)
    expect(onMeetingStop).toHaveBeenCalledTimes(1)
  })
})
