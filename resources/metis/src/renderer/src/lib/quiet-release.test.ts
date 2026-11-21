import { describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { DEFAULT_QUIET_MODE, type QuietDeferredBatch } from '@shared/quiet-mode-settings'
import { initialDeferral, stepDeferral, type DeferredTrigger } from '@shared/intervention-deferral'
import { createQuietOutputGate, evaluateQuietPolicy, type QuietPolicyInput } from '../../../main/quiet-policy'
import { quietReleaseAsk } from './quiet-release'

/**
 * Automatic cards are quiet-gated. These cases are the release contract: a deferred card is still owed when
 * the call or the share ends, including when listening has already stopped, and nothing is released while a
 * share is still on.
 */

const batch = (channels: QuietDeferredBatch['channels']): QuietDeferredBatch => ({
  channels,
  startedAtMs: 1_000,
  releasedAtMs: 2_500
})

function settings(
  over: Partial<Pick<PublicSettings, 'autoSuggest' | 'providerReady' | 'localSuggestReady' | 'localFallbackReady'>> = {}
): PublicSettings {
  return {
    autoSuggest: true,
    providerReady: true,
    localSuggestReady: false,
    localFallbackReady: false,
    ...over
  } as PublicSettings
}

function policyInput(over: Partial<QuietPolicyInput> = {}): QuietPolicyInput {
  return {
    quietMode: DEFAULT_QUIET_MODE,
    inCall: false,
    screenShare: { available: false, state: 'unknown' },
    focus: { voice: 'unknown', text: 'unknown' },
    ...over
  }
}

const share = (state: 'sharing' | 'not-sharing' | 'unknown', available = true): QuietPolicyInput['screenShare'] => ({
  available,
  state
})

describe('default quiet mode drops automatic cards', () => {
  it('reproduces the drop: a question in a call is deferred, then lost once listening has stopped', () => {
    const duringCall = policyInput({ inCall: true })
    const held = evaluateQuietPolicy(duringCall)
    expect(held.proactiveSuggestion).toBe('defer')
    expect(held.autoAnswerCard).toBe('defer')

    const released: QuietDeferredBatch[] = []
    const gate = createQuietOutputGate({ now: () => 2_500, onReleased: (next) => released.push(next) })
    expect(gate.offer('proactiveSuggestion', duringCall, false, () => undefined)).toBe('defer')
    expect(gate.offer('autoAnswerCard', duringCall, false, () => undefined)).toBe('defer')
    // The meeting ends and the share reading is explicitly clear. Listening is already false.
    gate.refresh(policyInput({ inCall: false, screenShare: share('not-sharing') }))
    expect(released).toHaveLength(1)

    const ask = quietReleaseAsk(released[0], {
      listening: false,
      settings: settings(),
      suggestAnswer: null
    })
    expect(ask).toMatchObject({ outputIntent: 'ambient' })
  })
})

describe('quiet card boundaries', () => {
  it('holds cards while a share or a call is on, and allows them only when both are off', () => {
    const cases: Array<[string, QuietPolicyInput, 'defer' | 'allow']> = [
      ['share on, call off', policyInput({ screenShare: share('sharing') }), 'defer'],
      ['share off, call on', policyInput({ inCall: true, screenShare: share('not-sharing') }), 'defer'],
      ['share on, call on', policyInput({ inCall: true, screenShare: share('sharing') }), 'defer'],
      ['share off, call off', policyInput({ screenShare: share('not-sharing') }), 'allow'],
      ['unknown share signal, call off', policyInput({ screenShare: share('unknown', false) }), 'defer'],
      ['unreadable live share', policyInput({ screenShare: share('unknown') }), 'defer']
    ]
    for (const [name, input, action] of cases) {
      const policy = evaluateQuietPolicy(input)
      expect(policy.proactiveSuggestion, name).toBe(action)
      expect(policy.autoAnswerCard, name).toBe(action)
    }
  })

  it('does not release a deferred card while the screen is still shared', () => {
    const sharing = policyInput({ screenShare: share('sharing') })
    const released: QuietDeferredBatch[] = []
    const gate = createQuietOutputGate({ now: () => 1, onReleased: (next) => released.push(next) })
    gate.offer('proactiveSuggestion', sharing, false, () => undefined)
    gate.refresh(sharing)
    gate.refresh(policyInput({ inCall: true, screenShare: share('sharing') }))
    expect(released).toEqual([])
    gate.refresh(policyInput({ inCall: false, screenShare: share('not-sharing') }))
    expect(released).toHaveLength(1)
  })

  it('still owes the card when listening stopped before the release', () => {
    const owed = quietReleaseAsk(batch(['proactiveSuggestion']), {
      listening: false,
      settings: settings(),
      suggestAnswer: null
    })
    expect(owed).toMatchObject({ mode: 'suggest', outputIntent: 'ambient' })

    const answer = quietReleaseAsk(batch(['autoAnswerCard']), {
      listening: false,
      settings: settings(),
      suggestAnswer: null
    })
    expect(answer).toMatchObject({ mode: 'answer', outputIntent: 'ambient' })
  })

  it('keeps the auto-suggest, provider and streaming gates', () => {
    const held = batch(['proactiveSuggestion', 'autoAnswerCard'])
    expect(
      quietReleaseAsk(held, { listening: false, settings: settings({ autoSuggest: false }), suggestAnswer: null })
    ).toBeNull()
    expect(
      quietReleaseAsk(held, {
        listening: false,
        settings: settings(),
        suggestAnswer: { streaming: true } as never
      })
    ).toBeNull()
    expect(
      quietReleaseAsk(batch(['proactiveSuggestion']), {
        listening: false,
        settings: settings({ providerReady: false }),
        suggestAnswer: null
      })
    ).toBeNull()
    expect(
      quietReleaseAsk(batch(['proactiveSuggestion']), {
        listening: false,
        settings: settings({ providerReady: false, localFallbackReady: true }),
        suggestAnswer: null
      })
    ).toMatchObject({ mode: 'suggest' })
  })
})

describe('quiet card release property', () => {
  it('listening does not change whether a released card is owed', () => {
    const channels: QuietDeferredBatch['channels'][] = [
      ['proactiveSuggestion'],
      ['autoAnswerCard'],
      ['toast', 'proactiveSuggestion', 'autoAnswerCard']
    ]
    for (const autoSuggest of [true, false]) {
      for (const providerReady of [true, false]) {
        for (const localFallbackReady of [true, false]) {
          for (const streaming of [true, false]) {
            for (const names of channels) {
              const state = {
                settings: settings({ autoSuggest, providerReady, localFallbackReady }),
                suggestAnswer: streaming ? ({ streaming: true } as never) : null
              }
              const whileListening = quietReleaseAsk(batch(names), { ...state, listening: true })
              const afterStop = quietReleaseAsk(batch(names), { ...state, listening: false })
              expect(afterStop).toEqual(whileListening)
            }
          }
        }
      }
    }
  })

  it('an explicit objection does not fall through to the question default', () => {
    expect(
      quietReleaseAsk(batch(['proactiveSuggestion', 'autoAnswerCard']), {
        listening: false,
        settings: settings(),
        suggestAnswer: null,
        kind: 'objection'
      })
    ).toBeNull()
    expect(
      quietReleaseAsk(batch(['proactiveSuggestion']), {
        listening: false,
        settings: settings(),
        suggestAnswer: null,
        kind: 'question',
        screenSharing: true
      })
    ).toBeNull()
    expect(
      quietReleaseAsk(batch(['proactiveSuggestion']), {
        listening: false,
        settings: settings(),
        suggestAnswer: null,
        kind: 'question',
        screenSharing: false
      })
    ).toMatchObject({ mode: 'suggest' })
  })

  it('a deferred objection must not reach answer cards', () => {
    const trigger = { id: 'objection', prompt: '', transcript: 'held', kind: 'objection' } as DeferredTrigger
    const queued = stepDeferral(initialDeferral(), {
      type: 'trigger',
      trigger,
      budgetOk: true,
      quiet: true,
      screenSharing: false
    }).state
    const stopped = stepDeferral(queued, { type: 'listening-stop' }).state
    const released = stepDeferral(stopped, { type: 'quiet-end', screenSharing: false })
    expect(released.state.trigger).toMatchObject({ kind: 'objection' })
    expect(released.admit).not.toBe('run')
    expect(released.state.name === 'released' || released.state.name === 'shown').toBe(false)
    const ask =
      released.admit === 'run'
        ? quietReleaseAsk(batch(['proactiveSuggestion', 'autoAnswerCard']), {
            listening: false,
            settings: settings(),
            suggestAnswer: null
          })
        : null
    expect(ask).toBeNull()
  })

  it('default mode defers a card when a call is on or the share is not explicitly off', () => {
    for (const inCall of [false, true]) {
      for (const available of [false, true]) {
        for (const state of ['sharing', 'not-sharing', 'unknown'] as const) {
          const policy = evaluateQuietPolicy(policyInput({ inCall, screenShare: { available, state } }))
          const shareActive = state !== 'not-sharing'
          const deferred = inCall || shareActive
          expect(policy.proactiveSuggestion).toBe(deferred ? 'defer' : 'allow')
          expect(policy.autoAnswerCard).toBe(deferred ? 'defer' : 'allow')
        }
      }
    }
  })
})
