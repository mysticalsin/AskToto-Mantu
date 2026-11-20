import { useEffect, useRef } from 'react'
import type { QuietDeferredBatch } from '@shared/quiet-mode-settings'
import type { AskRequest, AnswerState } from './ask-types'
import type { PublicSettings } from '@shared/ipc'
import { fieldContext, noDecisionAsk } from './ask-context'

/**
 * The one ambient ask to run when quiet mode ends and held output is released (G68), or null when nothing is owed.
 * It re-checks the gates the live question path uses (auto-suggest, a provider, no answer already streaming).
 * Listening is not one of those gates: the meeting often ends, and listening stops, before the held card can be shown.
 * The call still passes listening so the hook can keep its latest state in one object.
 */
export function quietReleaseAsk(
  batch: QuietDeferredBatch,
  state: { listening: boolean; settings: PublicSettings | null; suggestAnswer: AnswerState | null }
): AskRequest | null {
  const { settings, suggestAnswer } = state
  if (!(settings?.autoSuggest ?? true) || suggestAnswer?.streaming) return null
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
