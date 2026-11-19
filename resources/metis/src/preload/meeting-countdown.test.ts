import { describe, expect, it, vi } from 'vitest'
import { MEETING_COUNTDOWN_IPC } from '../shared/meeting-countdown'
import { createMeetingCountdownPreloadApi } from './meeting-countdown'

const bridge = () => {
  const on = vi.fn()
  const removeListener = vi.fn()
  const invoke = vi.fn().mockResolvedValue(undefined)
  return { on, removeListener, invoke, api: createMeetingCountdownPreloadApi({ on, removeListener, invoke } as never) }
}

describe('meeting countdown preload bridge', () => {
  it('hands a valid countdown to the listener and unsubscribes', () => {
    const { on, removeListener, api } = bridge()
    const listener = vi.fn()
    const off = api.onMeetingCountdown(listener)
    expect(on).toHaveBeenCalledTimes(1)
    expect(on.mock.calls[0][0]).toBe(MEETING_COUNTDOWN_IPC.show)
    on.mock.calls[0][1]({}, { id: 'c1', subject: 'Sync', seconds: 5 })
    expect(listener).toHaveBeenCalledWith({ id: 'c1', subject: 'Sync', seconds: 5 })
    off()
    expect(removeListener).toHaveBeenCalledWith(MEETING_COUNTDOWN_IPC.show, on.mock.calls[0][1])
  })

  it('accepts a countdown without a subject and drops a malformed one', () => {
    const { on, api } = bridge()
    const listener = vi.fn()
    api.onMeetingCountdown(listener)
    expect(on).toHaveBeenCalledTimes(1)
    on.mock.calls[0][1]({}, { id: 'c1', subject: null, seconds: 5 })
    expect(listener).toHaveBeenCalledTimes(1)
    for (const bad of [null, {}, { id: 'c1', seconds: 5 }, { id: 'c1', subject: 'S', seconds: 0 }, 'x'])
      on.mock.calls[0][1]({}, bad)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('hands the id of an ended countdown to the listener and ignores anything else', () => {
    const { on, removeListener, api } = bridge()
    const listener = vi.fn()
    const off = api.onMeetingCountdownEnd(listener)
    expect(on).toHaveBeenCalledTimes(1)
    expect(on.mock.calls[0][0]).toBe(MEETING_COUNTDOWN_IPC.end)
    on.mock.calls[0][1]({}, 'c1')
    on.mock.calls[0][1]({}, 42)
    expect(listener.mock.calls).toEqual([['c1']])
    off()
    expect(removeListener).toHaveBeenCalledWith(MEETING_COUNTDOWN_IPC.end, on.mock.calls[0][1])
  })

  it('confirms and cancels with the id on their own channels', async () => {
    const { invoke, api } = bridge()
    await api.meetingCountdownAck('c1')
    await api.meetingCountdownCancel('c1')
    expect(invoke.mock.calls).toEqual([
      [MEETING_COUNTDOWN_IPC.ack, { id: 'c1' }],
      [MEETING_COUNTDOWN_IPC.cancel, { id: 'c1' }]
    ])
  })
})
