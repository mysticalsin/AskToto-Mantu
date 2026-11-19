import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
import { registerMeetingCountdownIpc } from './meeting-countdown-ipc'

function setup(gate: () => void = () => undefined, over: { ackResult?: boolean } = {}) {
  const handlers = new Map<string, (e: unknown, raw: unknown) => unknown>()
  const order: string[] = []
  const assertMainWindow = vi.fn(() => {
    order.push('assert')
    gate()
  })
  const ack = vi.fn(() => {
    order.push('ack')
    return over.ackResult ?? true
  })
  const cancel = vi.fn(() => void order.push('cancel'))
  const lost = vi.fn()
  const hidden = vi.fn(() => void order.push('hidden'))
  const registered = registerMeetingCountdownIpc({
    ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
    assertMainWindow,
    ack,
    cancel,
    lost,
    hidden
  })
  const sender = new EventEmitter()
  /** The overlay of this sender confirms the countdown with this id. */
  const ackFrom = (from: EventEmitter, id: string): unknown =>
    handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender: from }, { id })
  return { handlers, order, ack, cancel, lost, hidden, sender, ackFrom, registered }
}

describe('meeting countdown IPC', () => {
  it('asserts the main window, then passes the id of a confirmation on', () => {
    const { handlers, order, ack, cancel, sender } = setup()
    handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, { id: 'c1' })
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

  it('asserts the main window, then passes the id of a hidden report on', () => {
    const { handlers, order, hidden, ack, cancel } = setup()
    handlers.get(MEETING_COUNTDOWN_IPC.hidden)?.({}, { id: 'c1' })
    expect(order).toEqual(['assert', 'hidden'])
    expect(hidden).toHaveBeenCalledWith('c1')
    expect(ack).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  const malformed = [undefined, null, {}, { id: '' }, { id: 5 }, { id: 'x'.repeat(65) }, 'c1']
  it.each(malformed)('ignores a malformed payload %j', (raw) => {
    const { handlers, ack, cancel, hidden, sender } = setup()
    handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, raw)
    handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({ sender }, raw)
    handlers.get(MEETING_COUNTDOWN_IPC.hidden)?.({ sender }, raw)
    expect(ack).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(hidden).not.toHaveBeenCalled()
    expect(sender.listenerCount('render-process-gone')).toBe(0)
  })

  it('does nothing when the sender is not the main window', () => {
    const { handlers, ack, cancel, hidden, sender } = setup(() => {
      throw new Error('not main window')
    })
    expect(() => handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, { id: 'c1' })).toThrow('not main window')
    expect(() => handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({ sender }, { id: 'c1' })).toThrow('not main window')
    expect(() => handlers.get(MEETING_COUNTDOWN_IPC.hidden)?.({ sender }, { id: 'c1' })).toThrow('not main window')
    expect(ack).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(hidden).not.toHaveBeenCalled()
    expect(sender.listenerCount('render-process-gone')).toBe(0)
  })

  it('registers no QA channel of its own', () => {
    const { handlers } = setup()
    expect([...handlers.keys()].sort()).toEqual(
      [MEETING_COUNTDOWN_IPC.ack, MEETING_COUNTDOWN_IPC.cancel, MEETING_COUNTDOWN_IPC.hidden].sort()
    )
  })

  describe('an overlay that confirmed the countdown and is then lost', () => {
    it('reports the countdown lost when the renderer process is gone', () => {
      const { lost, sender, ackFrom } = setup()
      ackFrom(sender, 'c1')
      sender.emit('render-process-gone', {}, { reason: 'crashed' })
      expect(lost).toHaveBeenCalledExactlyOnceWith('c1')
    })

    it('reports it lost when the main frame navigates (a reload)', () => {
      const { lost, sender, ackFrom } = setup()
      ackFrom(sender, 'c1')
      sender.emit('did-start-navigation', {}, 'file:///index.html', false, true)
      expect(lost).toHaveBeenCalledExactlyOnceWith('c1')
    })

    it('ignores in-page and subframe navigation', () => {
      const { lost, sender, ackFrom } = setup()
      ackFrom(sender, 'c1')
      sender.emit('did-start-navigation', {}, 'file:///index.html#a', true, true)
      sender.emit('did-start-navigation', {}, 'https://example.invalid', false, false)
      expect(lost).not.toHaveBeenCalled()
    })

    it('reports it once, and a newer confirmation takes over from the older one', () => {
      const { lost, sender, ackFrom } = setup()
      ackFrom(sender, 'c1')
      ackFrom(sender, 'c2')
      expect(sender.listenerCount('render-process-gone')).toBe(1)
      sender.emit('render-process-gone', {}, { reason: 'crashed' })
      sender.emit('render-process-gone', {}, { reason: 'crashed' })
      expect(lost).toHaveBeenCalledExactlyOnceWith('c2')
      expect(sender.listenerCount('render-process-gone')).toBe(0)
      expect(sender.listenerCount('did-start-navigation')).toBe(0)
    })
  })

  describe('the watch on the overlay', () => {
    it('attaches only when the confirmation is for the countdown on screen', () => {
      const { sender, ackFrom, ack } = setup(undefined, { ackResult: false })
      ackFrom(sender, 'stale')
      expect(ack).toHaveBeenCalledWith('stale')
      expect(sender.listenerCount('render-process-gone')).toBe(0)
      expect(sender.listenerCount('did-start-navigation')).toBe(0)
    })

    it('a stale confirmation leaves the watch of the current countdown in place', () => {
      const { lost, sender, ackFrom, ack } = setup()
      ackFrom(sender, 'c1')
      ack.mockReturnValueOnce(false)
      ackFrom(sender, 'stale')
      expect(sender.listenerCount('render-process-gone')).toBe(1)
      sender.emit('render-process-gone', {}, { reason: 'crashed' })
      expect(lost).toHaveBeenCalledExactlyOnceWith('c1')
    })

    it('stopWatching removes both listeners, and a crash afterwards reports nothing', () => {
      const { lost, sender, ackFrom, registered } = setup()
      ackFrom(sender, 'c1')
      expect(sender.listenerCount('render-process-gone')).toBe(1)
      registered.stopWatching()
      expect(sender.listenerCount('render-process-gone')).toBe(0)
      expect(sender.listenerCount('did-start-navigation')).toBe(0)
      registered.stopWatching()
      expect(lost).not.toHaveBeenCalled()
    })
  })
})
