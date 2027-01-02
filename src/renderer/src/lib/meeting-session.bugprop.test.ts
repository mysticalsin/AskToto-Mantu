import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  canStop,
  drainAction,
  IDLE_SESSION,
  meetingSessionNext,
  stopInProgress,
  type MeetingSession,
  type MeetingSessionEvent
} from './meeting-session'

const SEED = 20261129

const EVENTS = ['start', 'stop', 'leave', 'hand-off', 'drained'] as const satisfies readonly MeetingSessionEvent[]

function fold(events: readonly MeetingSessionEvent[]): MeetingSession {
  return events.reduce(meetingSessionNext, IDLE_SESSION)
}

describe('leaving Review during the drain still saves the tail (8ab60ed0)', () => {
  it('stop then leave keeps the save and the recap, and the drain then retires', () => {
    const stopped = meetingSessionNext(meetingSessionNext(IDLE_SESSION, 'start'), 'stop')
    expect(stopped).toEqual({ phase: 'stopping', recap: 'armed', epoch: 2 })
    expect(drainAction(stopped)).toBe('recap')
    const left = meetingSessionNext(stopped, 'leave')
    expect(left).toEqual({ phase: 'stopping', recap: 'unseen', epoch: 2 })
    expect(drainAction(left)).toBe('recap-unseen')
    expect(meetingSessionNext(left, 'drained')).toEqual({ phase: 'retired', epoch: 2 })
  })

  it('staying through the drain reaches review; a hand-off does not also recap', () => {
    const stayed = fold(['start', 'stop', 'drained'])
    expect(stayed).toEqual({ phase: 'review', epoch: 2 })
    const handed = fold(['start', 'hand-off'])
    expect(handed.phase).toBe('stopping')
    if (handed.phase === 'stopping') expect(handed.recap).toBe('handed-off')
    expect(drainAction(handed)).toBe('none')
  })

  it('every armed stop that the user leaves still recaps, and the epoch never rewinds', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...EVENTS), { minLength: 0, maxLength: 8 }), (events) => {
        let epoch = 0
        let session: MeetingSession = IDLE_SESSION
        for (const event of events) {
          session = meetingSessionNext(session, event)
          expect(session.epoch).toBeGreaterThanOrEqual(epoch)
          epoch = session.epoch
          expect(canStop(session)).toBe(session.phase === 'idle' || session.phase === 'live')
          expect(stopInProgress(session)).toBe(session.phase === 'stopping')
          if (session.phase === 'stopping' && session.recap === 'armed') {
            const left = meetingSessionNext(session, 'leave')
            expect(left).toEqual({ phase: 'stopping', recap: 'unseen', epoch: session.epoch })
            expect(drainAction(left)).toBe('recap-unseen')
          }
          if (session.phase === 'stopping' && session.recap === 'unseen') {
            expect(drainAction(session)).toBe('recap-unseen')
            expect(meetingSessionNext(session, 'drained').phase).toBe('retired')
          }
          if (session.phase !== 'stopping') expect(drainAction(session)).toBe('none')
        }
      }),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('an empty trace stays idle, and a second stop does not move the epoch', () => {
    expect(fold([])).toEqual(IDLE_SESSION)
    expect(drainAction(IDLE_SESSION)).toBe('none')
    const once = fold(['stop'])
    const twice = fold(['stop', 'stop'])
    expect(twice).toEqual(once)
    expect(once.epoch).toBe(1)
    expect(meetingSessionNext(IDLE_SESSION, 'leave')).toEqual(IDLE_SESSION)
    expect(meetingSessionNext(IDLE_SESSION, 'drained')).toEqual(IDLE_SESSION)
  })
})
