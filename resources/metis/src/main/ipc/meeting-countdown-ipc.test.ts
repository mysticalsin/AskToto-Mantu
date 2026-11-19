import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { MEETING_COUNTDOWN_IPC } from '@shared/meeting-countdown'
import {
  QA_MEETING_COUNTDOWN_ENV,
  qaMeetingCountdownEnabled,
  registerMeetingCountdownIpc
} from './meeting-countdown-ipc'

function setup(gate: () => void = () => undefined, over: { qaTrigger?: () => void } = {}) {
  const handlers = new Map<string, (e: unknown, raw: unknown) => unknown>()
  const order: string[] = []
  const assertMainWindow = vi.fn(() => {
    order.push('assert')
    gate()
  })
  const ack = vi.fn(() => void order.push('ack'))
  const cancel = vi.fn(() => void order.push('cancel'))
  const lost = vi.fn()
  registerMeetingCountdownIpc({
    ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
    assertMainWindow,
    ack,
    cancel,
    lost,
    ...over
  })
  const sender = new EventEmitter()
  /** The overlay of this sender confirms the countdown with this id. */
  const ackFrom = (from: EventEmitter, id: string): unknown =>
    handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender: from }, { id })
  return { handlers, order, ack, cancel, lost, sender, ackFrom }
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

  const malformed = [undefined, null, {}, { id: '' }, { id: 5 }, { id: 'x'.repeat(65) }, 'c1']
  it.each(malformed)('ignores a malformed payload %j', (raw) => {
    const { handlers, ack, cancel, sender } = setup()
    handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, raw)
    handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({ sender }, raw)
    expect(ack).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(sender.listenerCount('render-process-gone')).toBe(0)
  })

  it('does nothing when the sender is not the main window', () => {
    const { handlers, ack, cancel, sender } = setup(() => {
      throw new Error('not main window')
    })
    expect(() => handlers.get(MEETING_COUNTDOWN_IPC.ack)?.({ sender }, { id: 'c1' })).toThrow('not main window')
    expect(() => handlers.get(MEETING_COUNTDOWN_IPC.cancel)?.({ sender }, { id: 'c1' })).toThrow('not main window')
    expect(ack).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(sender.listenerCount('render-process-gone')).toBe(0)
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

  describe('QA trigger', () => {
    it('is not registered without a trigger', () => {
      const { handlers } = setup()
      expect(handlers.has(MEETING_COUNTDOWN_IPC.qaTrigger)).toBe(false)
    })

    it('asserts the main window, then runs the trigger', () => {
      const qaTrigger = vi.fn()
      const { handlers, order } = setup(() => undefined, { qaTrigger })
      const handler = handlers.get(MEETING_COUNTDOWN_IPC.qaTrigger)
      expect(handler).toEqual(expect.any(Function))
      handler?.({}, undefined)
      expect(order).toEqual(['assert'])
      expect(qaTrigger).toHaveBeenCalledTimes(1)
    })

    it('is refused for a sender that is not the main window', () => {
      const qaTrigger = vi.fn()
      const { handlers } = setup(
        () => {
          throw new Error('not main window')
        },
        { qaTrigger }
      )
      expect(() => handlers.get(MEETING_COUNTDOWN_IPC.qaTrigger)?.({}, undefined)).toThrow('not main window')
      expect(qaTrigger).not.toHaveBeenCalled()
    })
  })
})

describe('qaMeetingCountdownEnabled', () => {
  const env = { ASKTOTO_USERDATA: '/qa-profile', [QA_MEETING_COUNTDOWN_ENV]: '1' }
  const on = { qaIdentity: true, packaged: true, env }

  it('is on only for a packaged QA identity build on an isolated profile with the env set to 1', () => {
    expect(qaMeetingCountdownEnabled(on)).toBe(true)
  })

  it('is off in a shipping build and in an unpackaged run', () => {
    expect(qaMeetingCountdownEnabled({ ...on, qaIdentity: false })).toBe(false)
    expect(qaMeetingCountdownEnabled({ ...on, packaged: false })).toBe(false)
  })

  it('is off without an isolated profile, and without the exact env value', () => {
    const off = (over: Record<string, string>): boolean =>
      qaMeetingCountdownEnabled({ ...on, env: { ...env, ...over } })
    expect(qaMeetingCountdownEnabled({ ...on, env: { [QA_MEETING_COUNTDOWN_ENV]: '1' } })).toBe(false)
    expect(off({ ASKTOTO_USERDATA: '  ' })).toBe(false)
    expect(off({ [QA_MEETING_COUNTDOWN_ENV]: 'true' })).toBe(false)
    expect(off({ [QA_MEETING_COUNTDOWN_ENV]: '' })).toBe(false)
  })
})
