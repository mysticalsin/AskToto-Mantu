import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceStateSnapshot } from '@shared/voice/voice-turn'
import type { ChordWatcherEvent } from './chord-watcher'
import { VoiceSession, type VoiceSessionDeps } from './voice-session'

function harness() {
  const states: VoiceStateSnapshot[] = []
  let n = 0
  const deps: VoiceSessionDeps = {
    settings: () => ({ enabled: true }),
    chord: { refresh: () => undefined, status: () => 'running' },
    gate: {
      signedIn: () => true,
      meetingReserved: () => false,
      onboardingActive: () => false,
      windowVisible: () => true,
      explicitLeaseActive: () => false,
      availability: () => ({ ok: true })
    },
    activation: { mint: () => true, revoke: () => undefined },
    stopVoiceLease: () => undefined,
    speech: { prewarm: async () => undefined, releaseIdle: async () => undefined },
    speechBusyElsewhere: () => false,
    push: { begin: () => undefined, end: () => undefined, state: (s) => void states.push(s) },
    newTurnId: () => `turn-${++n}`
  }
  const session = new VoiceSession(deps)
  session.refresh()
  const emit = (event: ChordWatcherEvent): void => session.onChordEvent(event)
  return { session, states, emit, last: () => states.at(-1) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('VoiceSession readiness: listening is announced when the microphone is live, not before', () => {
  it('a new turn says it is still getting ready, then says it is capturing once the renderer reports so', () => {
    const h = harness()
    h.emit({ type: 'armed' })
    expect(h.last()).toMatchObject({ state: 'listening', capturing: false })
    const revision = h.last()?.revision as number
    h.session.report({ turnId: 'turn-1', phase: 'capturing' })
    expect(h.last()).toMatchObject({ state: 'listening', capturing: true })
    expect((h.last()?.revision as number) > revision).toBe(true)
  })

  it('a repeated capturing report publishes nothing new', () => {
    const h = harness()
    h.emit({ type: 'armed' })
    h.session.report({ turnId: 'turn-1', phase: 'capturing' })
    const count = h.states.length
    h.session.report({ turnId: 'turn-1', phase: 'capturing' })
    expect(h.states).toHaveLength(count)
  })

  it('only a listening snapshot carries the field', () => {
    const h = harness()
    expect(h.last()).not.toHaveProperty('capturing')
    h.emit({ type: 'armed' })
    h.session.report({ turnId: 'turn-1', phase: 'capturing' })
    h.emit({ type: 'released', reason: 'release' })
    expect(h.last()?.state).toBe('thinking')
    expect(h.last()).not.toHaveProperty('capturing')
  })
})
