import { describe, expect, it, vi } from 'vitest'
import {
  QA_MEETING_COUNTDOWN_CHANNEL,
  QA_MEETING_COUNTDOWN_ENV,
  qaMeetingCountdownEnabled,
  registerMeetingCountdownQaIpc
} from './meeting-countdown-qa'

describe('QA countdown trigger', () => {
  const setup = (gate: () => void = () => undefined) => {
    const handlers = new Map<string, (e: unknown) => unknown>()
    const order: string[] = []
    const trigger = vi.fn(() => void order.push('trigger'))
    registerMeetingCountdownQaIpc({
      ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
      assertMainWindow: () => {
        order.push('assert')
        gate()
      },
      trigger
    })
    return { handlers, order, trigger }
  }

  it('names its channel', () => {
    expect(QA_MEETING_COUNTDOWN_CHANNEL).toBe('meetingCountdown:qaTrigger')
  })

  it('asserts the main window, then runs the trigger', () => {
    const { handlers, order, trigger } = setup()
    expect([...handlers.keys()]).toEqual([QA_MEETING_COUNTDOWN_CHANNEL])
    handlers.get(QA_MEETING_COUNTDOWN_CHANNEL)?.({})
    expect(order).toEqual(['assert', 'trigger'])
    expect(trigger).toHaveBeenCalledTimes(1)
  })

  it('is refused for a sender that is not the main window', () => {
    const { handlers, trigger } = setup(() => {
      throw new Error('not main window')
    })
    expect(() => handlers.get(QA_MEETING_COUNTDOWN_CHANNEL)?.({})).toThrow('not main window')
    expect(trigger).not.toHaveBeenCalled()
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
