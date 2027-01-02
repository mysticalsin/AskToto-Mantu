import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AnswerState } from '../state'

/** A question that was still being answered when Stop was pressed, with its answer as it is now. */
export interface AskedQuestion {
  question: string
  answer: AnswerState
}

interface Pinned {
  id: string
  question: string
}

/**
 * The ask slot holds only what the person asked. The suggest slot also holds automatic cards, so there only the
 * run of the typed question counts. A finished answer is not carried over.
 */
export function questionAtStop(
  ask: AnswerState | null,
  suggest: AnswerState | null,
  typed: { id: string | null; text: string }
): Pinned | null {
  if (ask?.streaming) return { id: ask.id, question: ask.label ?? ask.prompt }
  if (suggest?.streaming && suggest.id === typed.id) return { id: suggest.id, question: typed.text }
  return null
}

/**
 * Call `pin` at the Stop click. `shown` lasts until the review page is left (`onPage` turns false again). A suggestion
 * for the call that just ended is stopped then: nobody would see it, and it would take the Stop meant for the summary.
 */
export function useLastQuestion(
  ask: AnswerState | null,
  suggest: { answer: AnswerState | null; cancel: () => unknown },
  typed: () => { id: string | null; text: string },
  onPage: boolean
): { pin: () => void; shown: AskedQuestion | null } {
  const [pinned, setPinned] = useState<Pinned | null>(null)
  const latest = useRef({ ask, suggest })
  latest.current = { ask, suggest }
  const pin = useCallback(() => {
    const { ask, suggest } = latest.current
    const kept = questionAtStop(ask, suggest.answer, typed())
    if (suggest.answer?.streaming && suggest.answer.id !== kept?.id) suggest.cancel()
    setPinned(kept)
  }, [typed])
  const wasOnPage = useRef(false)
  useEffect(() => {
    if (wasOnPage.current && !onPage) setPinned(null)
    wasOnPage.current = onPage
  }, [onPage])
  const answer = pinned ? [ask, suggest.answer].find((a) => a?.id === pinned.id) : null
  // One value while nothing changed, so the memoized review page does not render again for it.
  const shown = useMemo(
    () => (onPage && pinned && answer ? { question: pinned.question, answer } : null),
    [onPage, pinned, answer]
  )
  return { pin, shown }
}
