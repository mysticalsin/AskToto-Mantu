import { useEffect, useRef } from 'react'
import type { QuietDeferredBatch } from '@shared/quiet-mode-settings'
import type { AskRequest, AnswerState } from './ask-types'
import type { PublicSettings } from '@shared/ipc'
import { deferralOwed } from '@shared/intervention-deferral'
import type { TriggerKind } from '@shared/turn-triggers'
import { fieldContext, noDecisionAsk } from './ask-context'

/**
 * The one ambient ask to run when quiet mode ends and held output is released (G68), or null when nothing is owed.
 * The deferral machine decides whether the card is still owed: listening stopping does not clear it, and a
 * share still in progress does not release it. Auto-suggest, a provider, and an in-flight stream still gate the ask.
 */
/** Kind of the automatic card currently held for quiet release. Questions are the answer-card path. */
let heldKind: TriggerKind = 'question'

export function noteDeferredAnswerKind(kind: TriggerKind): void {
  heldKind = kind
}

export function quietReleaseAsk(
  batch: QuietDeferredBatch,
  state: { listening: boolean; settings: PublicSettings | null; suggestAnswer: AnswerState | null; kind?: TriggerKind }
): AskRequest | null {
  const { listening, settings, suggestAnswer } = state
  const owed = deferralOwed({
    listening,
    screenSharing: false,
    deferred: batch.channels.includes('autoAnswerCard') || batch.channels.includes('proactiveSuggestion'),
    kind: state.kind ?? heldKind
  })
  if (!owed || !(settings?.autoSuggest ?? true) || suggestAnswer?.streaming) return null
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
