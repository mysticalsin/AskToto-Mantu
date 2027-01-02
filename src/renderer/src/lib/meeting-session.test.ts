import { describe, expect, it } from 'vitest'
import {
  IDLE_SESSION,
  advanceMeetingSession,
  canStop,
  drainAction,
  meetingSessionNext,
  stopInProgress,
  type MeetingSession,
  type MeetingSessionEvent
} from './meeting-session'

const run = (events: MeetingSessionEvent[], from: MeetingSession = IDLE_SESSION): MeetingSession =>
  events.reduce(meetingSessionNext, from)

describe('meeting session', () => {
  it('Stop arms the recap once; a second Stop changes nothing', () => {
    const stopping = run(['start', 'stop'])
    expect(stopping).toEqual({ phase: 'stopping', recap: 'armed', epoch: 2 })
    expect(canStop(stopping)).toBe(false)
    expect(meetingSessionNext(stopping, 'stop')).toBe(stopping)
    expect(stopInProgress(stopping)).toBe(true)
  })

  it('a drain that ends while Review is still open fires the recap and lands in review', () => {
    const stopping = run(['start', 'stop'])
    expect(drainAction(stopping)).toBe('recap')
    expect(meetingSessionNext(stopping, 'drained')).toEqual({ phase: 'review', epoch: 2 })
  })

  it('leaving Review during the drain keeps the recap, marked as one nobody is looking at', () => {
    const left = run(['start', 'stop', 'leave'])
    expect(left).toEqual({ phase: 'stopping', recap: 'unseen', epoch: 2 })
    expect(stopInProgress(left)).toBe(true)
    expect(drainAction(left)).toBe('recap-unseen')
    expect(meetingSessionNext(left, 'drained')).toEqual({ phase: 'retired', epoch: 2 })
  })

  it('a hand-off (reset, New meeting, quit) leaves the drain end with nothing to do', () => {
    for (const events of [
      ['start', 'stop', 'hand-off'],
      ['start', 'hand-off'],
      ['start', 'stop', 'leave', 'hand-off']
    ] as const) {
      const handed = run([...events])
      expect(handed).toMatchObject({ phase: 'stopping', recap: 'handed-off' })
      expect(drainAction(handed)).toBe('none')
      expect(meetingSessionNext(handed, 'drained').phase).toBe('retired')
    }
  })

  it('a hand-off with nothing running stays idle, and a hand-off in Review retires it', () => {
    expect(run(['hand-off']).phase).toBe('idle')
    expect(run(['start', 'stop', 'drained', 'hand-off']).phase).toBe('retired')
  })

  it('leaving a finished Review retires it; leaving a live or idle meeting does nothing', () => {
    expect(run(['start', 'stop', 'drained', 'leave']).phase).toBe('retired')
    const live = run(['start'])
    expect(meetingSessionNext(live, 'leave')).toBe(live)
    expect(meetingSessionNext(IDLE_SESSION, 'leave')).toBe(IDLE_SESSION)
  })

  it('a retired or reviewed meeting cannot be stopped again until a fresh start', () => {
    const reviewed = run(['start', 'stop', 'drained'])
    expect(canStop(reviewed)).toBe(false)
    expect(canStop(run(['start', 'stop', 'drained', 'leave']))).toBe(false)
    expect(canStop(run(['start', 'stop', 'drained', 'leave', 'start']))).toBe(true)
  })

  it('a meeting kept after an objection is owed its summary like any stopped one', () => {
    const kept = run(['start', 'hand-off', 'drained', 'keep'])
    expect(drainAction(kept)).toBe('recap')
    expect(meetingSessionNext(kept, 'drained').phase).toBe('review')
  })

  it('drained is a no-op outside a stopping session', () => {
    for (const events of [[], ['start'], ['start', 'stop', 'drained']] as const) {
      const session = run([...events])
      expect(meetingSessionNext(session, 'drained')).toBe(session)
      expect(drainAction(session)).toBe('none')
    }
  })

  it('the epoch moves on every meeting boundary (start, Stop, hand-off) and not on leave or drain', () => {
    expect(run(['start']).epoch).toBe(1)
    expect(run(['start', 'stop']).epoch).toBe(2)
    expect(run(['start', 'stop', 'leave', 'drained']).epoch).toBe(2)
    expect(run(['start', 'stop', 'drained', 'start', 'stop']).epoch).toBe(4)
    expect(run(['start', 'hand-off']).epoch).toBe(2)
    expect(run(['start', 'stop', 'drained', 'hand-off']).epoch).toBe(3)
    expect(run(['start', 'stop', 'hand-off']).epoch).toBe(3)
    expect(run(['hand-off']).epoch).toBe(1) // idle: still a boundary
    expect(run(['start', 'stop', 'drained', 'leave', 'hand-off']).epoch).toBe(3) // retired: still a boundary
  })

  it('advanceMeetingSession writes the next session into the ref and returns it', () => {
    const ref = { current: IDLE_SESSION }
    expect(advanceMeetingSession(ref, 'start')).toBe(ref.current)
    expect(ref.current.phase).toBe('live')
  })
})
