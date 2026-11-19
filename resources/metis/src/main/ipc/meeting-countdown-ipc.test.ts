import { describe, expect, it, vi } from 'vitest'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
import { registerMeetingCountdownIpc } from './meeting-countdown-ipc'

function setup(gate: () => void = () => undefined) {
  const handlers = new Map<string, (e: unknown, raw: unknown) => unknown>()
  const order: string[] = []
  const assertMainWindow = vi.fn(() => {
    order.push('assert')
    gate()
  })
  const ack = vi.fn(() => void order.push('ack'))
  const cancel = vi.fn(() => void order.push('cancel'))
  registerMeetingCountdownIpc({
    ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
    assertMainWindow,
    ack,
    cancel
  })
  return { handlers, order, ack, cancel }
}

describe('meeting countdown IPC', () => {
  it('asserts the main window, then passes the id of a confirmation on', () => {
    const { handlers, order, ack, cancel } = setup()
    handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({}, { id: 'c1' })
    expect(order).toEqual(['assert', 'ack'])
    expect(ack).toHaveBeenCalledWith('c1')
    expect(cancel).not.toHaveBeenCalled()
  })

  it('asserts the main window, then passes the id of a Cancel on', () => {
    const { handlers, order, ack, cancel } = setup()
    handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({}, { id: 'c1' })
    expect(order).toEqual(['assert', 'cancel'])
    expect(cancel).toHaveBeenCalledWith('c1')
    expect(ack).not.toHaveBeenCalled()
  })

  const malformed = [undefined, null, {}, { id: '' }, { id: 5 }, { id: 'x'.repeat(65) }, 'c1']
  it.each(malformed)('ignores a malformed payload %j', (raw) => {
    const { handlers, ack, cancel } = setup()
    handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({}, raw)
    handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({}, raw)
    expect(ack).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('does nothing when the sender is not the main window', () => {
    const { handlers, ack, cancel } = setup(() => {
      throw new Error('not main window')
    })
    expect(() => handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({}, { id: 'c1' })).toThrow('not main window')
    expect(() => handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({}, { id: 'c1' })).toThrow('not main window')
    expect(ack).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })
})
