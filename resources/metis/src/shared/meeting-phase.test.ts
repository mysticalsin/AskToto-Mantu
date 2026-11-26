import { describe, expect, it } from 'vitest'
import {
  MeetingPhaseSchema,
  MeetingPhaseTransitionRequestSchema,
  canTransitionMeetingPhase,
  isMeetingActivePhase,
  isMeetingCapturingPhase,
  type MeetingPhase
} from './meeting-phase'

const phases: MeetingPhase[] = ['idle', 'admitting', 'capturing', 'paused', 'stopping', 'drained']

describe('meeting phase contract', () => {
  it('treats admitting, capturing, paused and stopping as the one active reservation', () => {
    expect(phases.filter(isMeetingActivePhase)).toEqual(['admitting', 'capturing', 'paused', 'stopping'])
    expect(isMeetingCapturingPhase('capturing')).toBe(true)
    expect(phases.filter(isMeetingCapturingPhase)).toEqual(['capturing'])
  })

  it('allows only the admitted lifecycle edges, including a direct idle landing', () => {
    expect(canTransitionMeetingPhase('idle', 'admitting')).toBe(true)
    expect(canTransitionMeetingPhase('drained', 'admitting')).toBe(true)
    expect(canTransitionMeetingPhase('drained', 'idle')).toBe(true)
    expect(canTransitionMeetingPhase('admitting', 'capturing')).toBe(true)
    expect(canTransitionMeetingPhase('admitting', 'stopping')).toBe(true)
    expect(canTransitionMeetingPhase('admitting', 'drained')).toBe(true)
    expect(canTransitionMeetingPhase('admitting', 'idle')).toBe(true)
    expect(canTransitionMeetingPhase('capturing', 'paused')).toBe(true)
    expect(canTransitionMeetingPhase('paused', 'capturing')).toBe(true)
    expect(canTransitionMeetingPhase('capturing', 'stopping')).toBe(true)
    expect(canTransitionMeetingPhase('paused', 'stopping')).toBe(true)
    expect(canTransitionMeetingPhase('stopping', 'drained')).toBe(true)
    expect(canTransitionMeetingPhase('stopping', 'idle')).toBe(true)
  })

  it('rejects illegal edges without a special case for a hard stop', () => {
    expect(canTransitionMeetingPhase('idle', 'paused')).toBe(false)
    expect(canTransitionMeetingPhase('idle', 'capturing')).toBe(false)
    expect(canTransitionMeetingPhase('admitting', 'paused')).toBe(false)
    expect(canTransitionMeetingPhase('drained', 'capturing')).toBe(false)
    expect(canTransitionMeetingPhase('drained', 'paused')).toBe(false)
    expect(canTransitionMeetingPhase('stopping', 'capturing')).toBe(false)
    expect(canTransitionMeetingPhase('capturing', 'admitting')).toBe(false)
  })

  it('parses the shared phase and transition request and refuses malformed payloads', () => {
    expect(MeetingPhaseSchema.parse('paused')).toBe('paused')
    expect(MeetingPhaseSchema.safeParse('listening').success).toBe(false)
    expect(MeetingPhaseTransitionRequestSchema.parse({ action: 'pause', startedAt: 12 })).toEqual({
      action: 'pause',
      startedAt: 12
    })
    expect(MeetingPhaseTransitionRequestSchema.parse({ action: 'reset', startedAt: null })).toEqual({
      action: 'reset',
      startedAt: null
    })
    for (const payload of [
      {},
      { action: 'pause' },
      { action: 'explode', startedAt: 1 },
      { action: 'pause', startedAt: 0 },
      { action: 'pause', startedAt: 1.5 },
      { action: 'pause', startedAt: '1' },
      { action: 'capturing', startedAt: -4 }
    ]) {
      expect(MeetingPhaseTransitionRequestSchema.safeParse(payload).success).toBe(false)
    }
  })
})
