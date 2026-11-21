import { describe, expect, it, vi } from 'vitest'
import { initialDeferral, stepDeferral } from '../shared/intervention-deferral'
import {
  createQuietOutputGate,
  evaluateQuietPolicy,
  quietCardSignals,
  screenShareActive,
  type QuietPolicyInput
} from './quiet-policy'

const input = (overrides: Partial<QuietPolicyInput> = {}): QuietPolicyInput => ({
  quietMode: 'calls-and-screen-sharing',
  inCall: false,
  screenShare: { available: false, state: 'unknown' },
  focus: { voice: 'unknown', text: 'unknown' },
  ...overrides
})

describe('G68 quiet output policy', () => {
  it('allows every channel when quiet mode and readable Focus are inactive', () => {
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'not-sharing' } }))).toEqual({
      toast: 'allow',
      sound: 'allow',
      spokenReply: 'allow',
      proactiveSuggestion: 'allow',
      autoAnswerCard: 'allow'
    })
  })

  it('defers text and drops audio while a meeting or known screen share is active', () => {
    const expected = {
      toast: 'defer',
      sound: 'drop',
      spokenReply: 'drop',
      proactiveSuggestion: 'defer',
      autoAnswerCard: 'defer'
    }
    expect(evaluateQuietPolicy(input({ inCall: true }))).toEqual(expected)
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'sharing' } }))).toEqual(expected)
  })

  it('lets Off override call and screen-share signals while Always quiets every channel', () => {
    const busy = input({ inCall: true, screenShare: { available: true, state: 'sharing' } })
    expect(evaluateQuietPolicy({ ...busy, quietMode: 'off' }).toast).toBe('allow')
    expect(evaluateQuietPolicy({ ...busy, quietMode: 'always' })).toEqual({
      toast: 'defer',
      sound: 'drop',
      spokenReply: 'drop',
      proactiveSuggestion: 'defer',
      autoAnswerCard: 'defer'
    })
  })

  it('treats an unknown share signal as not sharing and still defers a live call', () => {
    expect(evaluateQuietPolicy(input({ screenShare: { available: false, state: 'unknown' } })).toast).toBe('allow')
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'unknown' } })).toast).toBe('allow')
    expect(
      evaluateQuietPolicy(input({ inCall: true, screenShare: { available: false, state: 'unknown' } })).toast
    ).toBe('defer')
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'sharing' } })).toast).toBe('defer')
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'not-sharing' } })).toast).toBe('allow')
  })

  it('uses separate text and voice Focus signals', () => {
    const clear = { available: true, state: 'not-sharing' } as const
    expect(
      evaluateQuietPolicy(input({ screenShare: clear, focus: { voice: 'active', text: 'inactive' } }))
    ).toMatchObject({
      toast: 'allow',
      proactiveSuggestion: 'allow',
      autoAnswerCard: 'allow',
      sound: 'drop',
      spokenReply: 'drop'
    })
    expect(
      evaluateQuietPolicy(input({ screenShare: clear, focus: { voice: 'inactive', text: 'active' } }))
    ).toMatchObject({
      toast: 'defer',
      proactiveSuggestion: 'defer',
      autoAnswerCard: 'defer',
      sound: 'allow',
      spokenReply: 'allow'
    })
  })

  it('assumes an unreadable OS Focus state is inactive', () => {
    const clear = input({ screenShare: { available: true, state: 'not-sharing' } })
    expect(evaluateQuietPolicy(clear).toast).toBe('allow')
    expect(evaluateQuietPolicy(clear).sound).toBe('allow')
  })

  it('never suppresses a direct owner request', () => {
    const deliver = vi.fn()
    const gate = createQuietOutputGate({ now: () => 100, onReleased: vi.fn() })
    expect(gate.offer('spokenReply', input({ quietMode: 'always' }), true, deliver)).toBe('allow')
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('treats an unknown share as possibly sharing, and session end still releases', () => {
    const unknown = { available: false, state: 'unknown' as const }
    expect(screenShareActive(unknown)).toBe(true)
    expect(screenShareActive({ available: true, state: 'unknown' })).toBe(true)
    expect(evaluateQuietPolicy(input({ inCall: false, screenShare: unknown })).autoAnswerCard).toBe('defer')
    expect(quietCardSignals(input({ inCall: false, screenShare: unknown })).screenSharing).toBe(true)
    const held = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: { id: 'q', prompt: '', transcript: 'held', kind: 'question' },
      budgetOk: true,
      quiet: true,
      screenSharing: true
    }).state
    const quietEnd = stepDeferral(held, { type: 'quiet-end', screenSharing: true })
    expect(quietEnd.admit).not.toBe('run')
    expect(quietEnd.state.name).not.toBe('released')
    const ended = stepDeferral(held, { type: 'session-end' })
    expect(ended.state.name).toBe('released')
    expect(ended.admit).toBe('run')
    expect(ended.state.screenSharing).toBe(false)
    expect(ended.state.trigger).toBeNull()
  })

  it('releases a card when the call ends and the only share reading is unknown', () => {
    const unknown = { available: false, state: 'unknown' as const }
    expect(screenShareActive(unknown)).toBe(false)
    expect(screenShareActive({ available: true, state: 'sharing' })).toBe(true)
    expect(evaluateQuietPolicy(input({ inCall: false, screenShare: unknown })).autoAnswerCard).toBe('allow')
    expect(evaluateQuietPolicy(input({ inCall: false, screenShare: unknown })).toast).toBe('allow')
    expect(evaluateQuietPolicy(input({ inCall: true, screenShare: unknown })).autoAnswerCard).toBe('defer')
    expect(evaluateQuietPolicy(input({ inCall: true, screenShare: { available: true, state: 'sharing' } })).toast).toBe(
      'defer'
    )
    expect(quietCardSignals(input({ inCall: false, screenShare: unknown }))).toEqual({
      quiet: false,
      screenSharing: false
    })
    expect(quietCardSignals(input({ inCall: false, screenShare: { available: true, state: 'sharing' } }))).toEqual({
      quiet: true,
      screenSharing: true
    })
  })

  it('does not release a held card on quiet-end while a share is known', () => {
    const sharing = { available: true, state: 'sharing' as const }
    expect(screenShareActive(sharing)).toBe(true)
    expect(screenShareActive({ available: false, state: 'unknown' })).toBe(false)
    const signals = quietCardSignals(input({ inCall: false, screenShare: sharing }))
    expect(signals).toEqual({ quiet: true, screenSharing: true })
    const held = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger: { id: 'q', prompt: '', transcript: 'THEM: what is the budget', kind: 'question' },
      budgetOk: true,
      quiet: true,
      screenSharing: true
    }).state
    const next = stepDeferral(held, { type: 'quiet-end', screenSharing: signals.screenSharing })
    expect(next.admit).not.toBe('run')
    expect(next.state.name).not.toBe('shown')
    expect(next.state.name).not.toBe('released')
  })

  it('reports the card signals the deferral machine steps on', () => {
    expect(quietCardSignals(input({ inCall: true, screenShare: { available: true, state: 'not-sharing' } }))).toEqual({
      quiet: true,
      screenSharing: false
    })
    expect(quietCardSignals(input({ screenShare: { available: true, state: 'sharing' } }))).toEqual({
      quiet: true,
      screenSharing: true
    })
    expect(quietCardSignals(input({ screenShare: { available: true, state: 'not-sharing' } }))).toEqual({
      quiet: false,
      screenSharing: false
    })
  })

  it('coalesces deferred channels and releases one batch when quiet ends', () => {
    let now = 100
    const onReleased = vi.fn()
    const gate = createQuietOutputGate({ now: () => now, onReleased })
    const quiet = input({ inCall: true })
    expect(gate.offer('toast', quiet, false, vi.fn())).toBe('defer')
    expect(gate.offer('toast', quiet, false, vi.fn())).toBe('defer')
    expect(gate.offer('autoAnswerCard', quiet, false, vi.fn())).toBe('defer')
    now = 250
    const clear = input({ screenShare: { available: true, state: 'not-sharing' } })
    gate.refresh(clear)
    expect(onReleased).toHaveBeenCalledOnce()
    expect(onReleased).toHaveBeenCalledWith({
      channels: ['toast', 'autoAnswerCard'],
      startedAtMs: 100,
      releasedAtMs: 250
    })
    gate.refresh(clear)
    expect(onReleased).toHaveBeenCalledOnce()
  })
})
