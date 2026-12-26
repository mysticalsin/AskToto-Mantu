import { useEffect, useRef } from 'react'
import type { QuietDeferredBatch } from '@shared/quiet-mode-settings'
import type { AskRequest, AnswerState } from './ask-types'
import type { PublicSettings } from '@shared/ipc'
import { deferralOwed, initialDeferral, stepDeferral, type DeferralState } from '@shared/intervention-deferral'
import type { TriggerKind } from '@shared/turn-triggers'
import { fieldContext, noDecisionAsk } from './ask-context'

/**
 * The one ambient ask to run when quiet mode ends and held output is released (G68), or null when nothing is owed.
 * The deferral machine decides whether the card is still owed: listening stopping does not clear it, and a
 * share still in progress does not release it. Auto-suggest, a provider, and an in-flight stream still gate the ask.
 * The held trigger kind lives on that machine, not in a flag beside it.
 */
let releaseState: DeferralState = initialDeferral()

/** Records the trigger kind on the release machine. A held question is not replaced by a later objection. */
export function noteDeferredAnswerKind(kind: TriggerKind): void {
  if (releaseState.trigger?.kind === 'question' && kind !== 'question') return
  releaseState = stepDeferral(releaseState, {
    type: 'trigger',
    trigger: {
      id: 'answer',
      prompt: releaseState.trigger?.prompt ?? 'held',
      transcript: releaseState.trigger?.transcript ?? 'held',
      kind
    },
    budgetOk: true,
    quiet: true,
    screenSharing: releaseState.screenSharing
  }).state
}

export function resetDeferredAnswerState(): void {
  releaseState = initialDeferral()
}

export function quietReleaseAsk(
  batch: QuietDeferredBatch,
  state: {
    listening: boolean
    settings: PublicSettings | null
    suggestAnswer: AnswerState | null
    kind?: TriggerKind
    /** True only when the caller knows a share is still on. The quiet gate does not emit a release then. */
    screenSharing?: boolean
  }
): AskRequest | null {
  const { listening, settings, suggestAnswer } = state
  // Manual mode still asks for a deferred shadow card. Quiet release does not cancel that ask.
  const interruptionMode = settings && 'interruptionMode' in settings ? settings.interruptionMode : undefined
  const owed = deferralOwed({
    listening,
    screenSharing: state.screenSharing === true || releaseState.screenSharing,
    deferred: batch.channels.includes('autoAnswerCard') || batch.channels.includes('proactiveSuggestion'),
    kind: state.kind ?? releaseState.trigger?.kind
  })
  if (
    (interruptionMode === 'manual' && !owed) ||
    !owed ||
    !(settings?.autoSuggest ?? true) ||
    suggestAnswer?.streaming
  ) {
    return null
  }
  if (batch.channels.includes('autoAnswerCard') && settings?.providerReady) return noDecisionAsk()
  const canSuggest = settings?.providerReady || settings?.localSuggestReady || settings?.localFallbackReady
  if (batch.channels.includes('proactiveSuggestion') && canSuggest) {
    return { mode: 'suggest', outputIntent: 'ambient', context: fieldContext('conversation') }
  }
  return null
}

/** Runs the ambient ask owed after a quiet period ends, using the latest listening, settings and answer state. */
export function useQuietRelease(
  listening: boolean,
  settings: PublicSettings | null,
  suggest: { answer: AnswerState | null; run: (req: AskRequest) => string }
): void {
  const latest = useRef({ listening, settings, suggest })
  latest.current = { listening, settings, suggest }
  useEffect(
    () =>
      window.toto.onQuietOutputReleased((batch) => {
        const { listening: live, settings: current, suggest: card } = latest.current
        const req = quietReleaseAsk(batch, { listening: live, settings: current, suggestAnswer: card.answer })
        if (req) card.run(req)
      }),
    []
  )
}
