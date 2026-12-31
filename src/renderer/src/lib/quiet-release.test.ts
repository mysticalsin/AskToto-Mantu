import { describe, expect, it } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { DEFAULT_QUIET_MODE, type QuietDeferredBatch } from '@shared/quiet-mode-settings'
import { initialDeferral, stepDeferral, type DeferredTrigger } from '@shared/intervention-deferral'
import { createQuietOutputGate, evaluateQuietPolicy, type QuietPolicyInput } from '../../../main/quiet-policy'
import { quietReleaseAsk } from './quiet-release'

/**
 * Automatic cards are quiet-gated. These cases are the release contract: a deferred card is owed when quiet ends
 * during its call, nothing is released while a share is still on, and a card goes with the call it was held in.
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
  it('a question held in a call is asked again when quiet ends during the call', () => {
    const duringCall = policyInput({ inCall: true })
    const held = evaluateQuietPolicy(duringCall)
    expect(held.proactiveSuggestion).toBe('defer')
    expect(held.autoAnswerCard).toBe('defer')

    const released: QuietDeferredBatch[] = []
    const gate = createQuietOutputGate({ now: () => 2_500, onReleased: (next) => released.push(next) })
    expect(gate.offer('proactiveSuggestion', duringCall, false, () => undefined)).toBe('defer')
    expect(gate.offer('autoAnswerCard', duringCall, false, () => undefined)).toBe('defer')
    gate.refresh({ ...duringCall, quietMode: 'off' })
    expect(released).toHaveLength(1)

    const ask = quietReleaseAsk(released[0], {
      listening: true,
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
    const sharing = policyInput({ inCall: true, screenShare: share('sharing') })
    const released: QuietDeferredBatch[] = []
    const gate = createQuietOutputGate({ now: () => 1, onReleased: (next) => released.push(next) })
    gate.offer('proactiveSuggestion', sharing, false, () => undefined)
    gate.refresh(sharing)
    expect(released).toEqual([])
    gate.refresh(policyInput({ inCall: true, quietMode: 'off', screenShare: share('not-sharing') }))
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

  it('never takes the place of a card the person asked for', () => {
    const over = (outputIntent: 'direct' | 'ambient'): ReturnType<typeof quietReleaseAsk> =>
      quietReleaseAsk(batch(['proactiveSuggestion']), {
        listening: true,
        settings: settings(),
        suggestAnswer: { id: 'card', text: 'Say the date', streaming: false, error: null, prompt: '', outputIntent }
      })
    expect(over('direct')).toBeNull()
    expect(over('ambient')).toMatchObject({ mode: 'suggest', outputIntent: 'ambient' })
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
