import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceBegin, VoiceStateSnapshot } from '@shared/voice/voice-turn'
import { VoiceSession, type VoiceSessionDeps } from './voice-session'

type Availability = ReturnType<VoiceSessionDeps['gate']['availability']>

function harness(over: { standalone?: boolean } = {}) {
  const gate = {
    signedIn: true,
    meetingReserved: false,
    onboardingActive: false,
    windowVisible: false,
    explicitLeaseActive: false,
    availability: { ok: true } as Availability
  }
  const begins: VoiceBegin[] = []
  const states: VoiceStateSnapshot[] = []
  const audits: Array<{ phase: string; detail?: Record<string, unknown> }> = []
  const mint = vi.fn(() => true)
  let n = 0
  const deps: VoiceSessionDeps = {
    settings: () => ({ enabled: true }),
    chord: { refresh: () => undefined, status: () => 'running' },
    gate: {
      signedIn: () => gate.signedIn,
      meetingReserved: () => gate.meetingReserved,
      onboardingActive: () => gate.onboardingActive,
      windowVisible: () => gate.windowVisible,
      explicitLeaseActive: () => gate.explicitLeaseActive,
      availability: () => gate.availability
    },
    activation: { mint, revoke: () => undefined },
    stopVoiceLease: () => undefined,
    speech: { prewarm: async () => undefined, releaseIdle: async () => undefined },
    speechBusyElsewhere: () => false,
    push: { begin: (p) => void begins.push(p), end: () => undefined, state: (s) => void states.push(s) },
    newTurnId: () => `turn-${++n}`,
    audit: (phase, detail) => void audits.push({ phase, detail }),
    ...(over.standalone ? { standalone: true } : {})
  }
  const session = new VoiceSession(deps)
  session.refresh()
  return { session, gate, begins, states, audits, mint }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('VoiceSession with a standalone capture', () => {
  it('canStart is true only when a hold would be accepted, so an early arm never opens a microphone for a refusal', () => {
    const h = harness({ standalone: true })
    h.gate.windowVisible = false
    expect(h.session.canStart()).toBe(true)
    h.gate.signedIn = false
    expect(h.session.canStart()).toBe(false)
    h.gate.signedIn = true
    h.gate.meetingReserved = true
    expect(h.session.canStart()).toBe(false)
    h.gate.meetingReserved = false
    h.gate.availability = { ok: false, reason: 'not_installed' }
    expect(h.session.canStart()).toBe(false)
    h.gate.availability = { ok: true }
    h.gate.explicitLeaseActive = true
    expect(h.session.canStart()).toBe(false)
  })

  it('canStart is false while a turn is live', () => {
    const h = harness({ standalone: true })
    h.session.onChordEvent({ type: 'armed' })
    expect(h.session.canStart()).toBe(false)
  })

  it('a hidden window is no reason to refuse, and the audit names the standalone path', () => {
    const h = harness({ standalone: true })
    h.session.onChordEvent({ type: 'armed' })
    expect(h.session.snapshot().state).toBe('listening')
    expect(h.audits[0]).toEqual({ phase: 'started', detail: { reason: 'standalone' } })
  })

  it('without a standalone capture a hidden window still refuses', () => {
    const h = harness({ standalone: false })
    h.session.onChordEvent({ type: 'armed' })
    expect(h.session.snapshot()).toMatchObject({ state: 'failed', reason: 'window_hidden' })
    expect(h.session.canStart()).toBe(false)
  })

  it('ownsTurn names exactly the live turn', () => {
    const h = harness({ standalone: true })
    expect(h.session.ownsTurn('turn-1')).toBe(false)
    h.session.onChordEvent({ type: 'armed' })
    expect(h.session.ownsTurn('turn-1')).toBe(true)
    expect(h.session.ownsTurn('turn-2')).toBe(false)
    h.session.onChordEvent({ type: 'released', reason: 'release' })
    expect(h.session.ownsTurn('turn-1')).toBe(true)
    h.session.onSpeechFinished({ ok: true } as never)
    expect(h.session.ownsTurn('turn-1')).toBe(false)
  })

  it('abandon ends a listening or thinking turn silently, and does nothing without one', () => {
    const h = harness({ standalone: true })
    h.session.abandon()
    expect(h.session.snapshot().state).toBe('idle')
    h.session.onChordEvent({ type: 'armed' })
    h.session.abandon()
    expect(h.session.snapshot()).toMatchObject({ state: 'idle', reason: null })
    expect(h.session.ownsTurn('turn-1')).toBe(false)
  })

  it('a text claim is still single use and only exists while the turn is waiting for recognition', () => {
    const h = harness({ standalone: true })
    expect(h.session.claimTurn()).toBeNull()
    h.session.onChordEvent({ type: 'armed' })
    expect(h.session.claimTurn()).toBeNull()
    h.session.onChordEvent({ type: 'released', reason: 'release' })
    const claim = h.session.claimTurn()
    expect(claim?.valid()).toBe(true)
    expect(h.session.claimTurn()).toBeNull()
    expect(claim?.consume()).toBe(true)
    expect(claim?.consume()).toBe(false)
  })
})
