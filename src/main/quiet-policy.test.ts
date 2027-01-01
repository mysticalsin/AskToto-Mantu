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

async function loadTimeCriticalNoticeAction(): Promise<(sample: QuietPolicyInput) => 'allow' | 'defer' | 'drop'> {
  const policy = (await import('./quiet-policy')) as {
    timeCriticalNoticeAction?: (sample: QuietPolicyInput) => 'allow' | 'defer' | 'drop'
  }
  const decide = policy.timeCriticalNoticeAction
  if (!decide) throw new Error('timeCriticalNoticeAction is not exported')
  return decide
}

describe('G68 quiet output policy', () => {
  it('allows every channel when quiet mode and readable Focus are inactive', () => {
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'not-sharing' } }))).toEqual({
      toast: 'allow',
      sound: 'allow',
      proactiveSuggestion: 'allow',
      autoAnswerCard: 'allow',
      coachCue: 'allow'
    })
  })

  it('defers text and drops audio while a meeting or known screen share is active', () => {
    const expected = {
      toast: 'defer',
      sound: 'drop',
      proactiveSuggestion: 'defer',
      autoAnswerCard: 'defer'
    }
    expect(evaluateQuietPolicy(input({ inCall: true }))).toEqual({ ...expected, coachCue: 'allow' })
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'sharing' } }))).toEqual({
      ...expected,
      coachCue: 'defer'
    })
  })

  it('lets coach cues through a call and holds them only for Always, a readable share or text Focus', () => {
    const call = input({ inCall: true })
    expect(evaluateQuietPolicy(call).proactiveSuggestion).toBe('defer')
    expect(evaluateQuietPolicy(call).coachCue).toBe('allow')
    expect(evaluateQuietPolicy({ ...call, quietMode: 'always' }).coachCue).toBe('defer')
    expect(evaluateQuietPolicy({ ...call, screenShare: { available: true, state: 'sharing' } }).coachCue).toBe('defer')
    expect(evaluateQuietPolicy({ ...call, screenShare: { available: false, state: 'unknown' } }).coachCue).toBe('allow')
    expect(evaluateQuietPolicy({ ...call, focus: { voice: 'unknown', text: 'active' } }).coachCue).toBe('defer')
    expect(evaluateQuietPolicy({ ...call, quietMode: 'off' }).coachCue).toBe('allow')
  })

  it('lets Off override call and screen-share signals while Always quiets every channel', () => {
    const busy = input({ inCall: true, screenShare: { available: true, state: 'sharing' } })
    expect(evaluateQuietPolicy({ ...busy, quietMode: 'off' }).toast).toBe('allow')
    expect(evaluateQuietPolicy({ ...busy, quietMode: 'always' })).toEqual({
      toast: 'defer',
      sound: 'drop',
      proactiveSuggestion: 'defer',
      autoAnswerCard: 'defer',
      coachCue: 'defer'
    })
  })

  it('keeps holding on an unknown share signal and allows only an explicit not-sharing reading', () => {
    expect(evaluateQuietPolicy(input({ screenShare: { available: false, state: 'unknown' } })).toast).toBe('defer')
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'unknown' } })).toast).toBe('defer')
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'not-sharing' } })).toast).toBe('allow')
    expect(evaluateQuietPolicy(input({ screenShare: { available: false, state: 'not-sharing' } })).toast).toBe('allow')
  })

  it('lets a time-critical notice through an unreadable share and holds it like a coach cue', async () => {
    const decide = await loadTimeCriticalNoticeAction()
    const clear = { available: true, state: 'not-sharing' } as const
    expect(decide(input())).toBe('allow')
    expect(decide(input({ inCall: true }))).toBe('allow')
    expect(decide(input({ screenShare: { available: false, state: 'sharing' } }))).toBe('allow')
    expect(decide(input({ screenShare: { available: true, state: 'sharing' } }))).toBe('defer')
    expect(decide(input({ screenShare: { available: true, state: 'unknown' } }))).toBe('defer')
    expect(decide(input({ quietMode: 'always', screenShare: clear }))).toBe('defer')
    expect(decide(input({ quietMode: 'off', screenShare: clear }))).toBe('allow')
    expect(decide(input({ quietMode: 'off', screenShare: { available: true, state: 'sharing' } }))).toBe('defer')
    expect(decide(input({ screenShare: clear, focus: { voice: 'unknown', text: 'active' } }))).toBe('defer')
    expect(decide(input({ screenShare: clear, focus: { voice: 'active', text: 'inactive' } }))).toBe('allow')
    expect(evaluateQuietPolicy(input()).toast).toBe('defer')
    expect(evaluateQuietPolicy(input({ screenShare: { available: true, state: 'unknown' } })).toast).toBe('defer')
  })

  it('holds a time-critical notice on exactly the same signals as a coach cue', async () => {
    const decide = await loadTimeCriticalNoticeAction()
    const shares = [
      { available: false, state: 'unknown' },
      { available: false, state: 'sharing' },
      { available: false, state: 'not-sharing' },
      { available: true, state: 'unknown' },
      { available: true, state: 'sharing' },
      { available: true, state: 'not-sharing' }
    ] as const
    const modes = ['off', 'calls-and-screen-sharing', 'always'] as const
    const signals = ['active', 'inactive', 'unknown'] as const
    for (const quietMode of modes) {
      for (const inCall of [false, true]) {
        for (const screenShare of shares) {
          for (const text of signals) {
            for (const voice of signals) {
              const sample = input({ quietMode, inCall, screenShare: { ...screenShare }, focus: { voice, text } })
              expect(decide(sample)).toBe(evaluateQuietPolicy(sample).coachCue)
            }
          }
        }
      }
    }
  })

  it('uses separate text and voice Focus signals', () => {
    const clear = { available: true, state: 'not-sharing' } as const
    expect(
      evaluateQuietPolicy(input({ screenShare: clear, focus: { voice: 'active', text: 'inactive' } }))
    ).toMatchObject({
      toast: 'allow',
      proactiveSuggestion: 'allow',
      autoAnswerCard: 'allow',
      sound: 'drop'
    })
    expect(
      evaluateQuietPolicy(input({ screenShare: clear, focus: { voice: 'inactive', text: 'active' } }))
    ).toMatchObject({
      toast: 'defer',
      proactiveSuggestion: 'defer',
      autoAnswerCard: 'defer',
      sound: 'allow'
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
    expect(gate.offer('sound', input({ quietMode: 'always' }), true, deliver)).toBe('allow')
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('treats an unknown share as possibly sharing', () => {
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
  })

  it('does not release a held card on quiet-end while a share is known', () => {
    const sharing = { available: true, state: 'sharing' as const }
    expect(screenShareActive(sharing)).toBe(true)
    expect(screenShareActive({ available: true, state: 'not-sharing' })).toBe(false)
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
    const clear = input({ inCall: true, quietMode: 'off' })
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

  it('forgets the cards held in a call once the call has ended, and still releases its notices', () => {
    const onReleased = vi.fn()
    const gate = createQuietOutputGate({ now: () => 1, onReleased })
    const call = input({ inCall: true })
    for (const channel of ['toast', 'proactiveSuggestion', 'autoAnswerCard'] as const) {
      expect(gate.offer(channel, call, false, vi.fn())).toBe('defer')
    }
    gate.refresh(input())
    gate.refresh(input({ inCall: true, quietMode: 'off' }))
    expect(onReleased.mock.calls).toEqual([[{ channels: ['toast'], startedAtMs: 1, releasedAtMs: 1 }]])
  })
})
