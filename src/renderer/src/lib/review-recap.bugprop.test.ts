import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { AnswerState } from './ask-types'
import { resolveReviewRecap, type ReviewRecapInput } from './review-recap'

const SEED = 20261129

function answer(over: Partial<AnswerState> & Pick<AnswerState, 'id'>): AnswerState {
  return { text: 'synthetic', streaming: false, error: null, prompt: '', ...over }
}

function input(over: Partial<ReviewRecapInput> = {}): ReviewRecapInput {
  return {
    pastMeeting: null,
    recapGenTargetFile: null,
    recapGenAnswer: null,
    recapGenRunId: 'run',
    recapGenPrevText: '',
    liveAnswer: null,
    liveRecapRunId: '',
    transcriptEmpty: true,
    ...over
  }
}

describe('empty meeting must not show a previous ask (bfd5ec7e)', () => {
  it('a foreign or empty transcript never becomes this meeting summary', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom('pending' as const, 'complete' as const, 'incomplete' as const, undefined),
        (runId, otherId, transcriptEmpty, streaming, completion) => {
          const foreignId = otherId === runId ? `${otherId}-b` : otherId
          const live = answer({
            id: foreignId,
            text: 'synthetic-previous',
            streaming,
            awaitingFirst: streaming,
            completion
          })
          const shown = resolveReviewRecap(
            input({ liveAnswer: live, liveRecapRunId: runId, transcriptEmpty })
          )
          expect(shown.liveRecap).toBeNull()
          expect(shown.displayedRecapStatus).toBeUndefined()
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('an empty transcript hides a matching answer, including a hollow or errored one', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 24 }),
        fc.boolean(),
        fc.constantFrom(null, 'synthetic-error'),
        (text, streaming, error) => {
          const live = answer({ id: 'run', text, streaming, awaitingFirst: streaming, error })
          const shown = resolveReviewRecap(
            input({ liveAnswer: live, liveRecapRunId: 'run', transcriptEmpty: true })
          )
          expect(shown.liveRecap).toBeNull()
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a matching answer with speech is this meeting, unless it is still the previous text', () => {
    const live = answer({
      id: 'run',
      text: 'synthetic-this',
      streaming: true,
      awaitingFirst: true,
      completion: 'pending'
    })
    const waiting = resolveReviewRecap(
      input({ liveAnswer: live, liveRecapRunId: 'run', transcriptEmpty: false })
    )
    expect(waiting.liveRecap).toBeNull()
    const settled = answer({ id: 'run', text: 'synthetic-this', completion: 'incomplete' })
    const shown = resolveReviewRecap(
      input({ liveAnswer: settled, liveRecapRunId: 'run', transcriptEmpty: false })
    )
    expect(shown.liveRecap).toBe(settled)
    expect(shown.displayedRecapStatus).toBe('incomplete')
  })

  it('a recap generation keeps a placeholder until its own text arrives', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 20 }), (previous) => {
        const stale = answer({ id: 'older', text: previous, streaming: true })
        const shown = resolveReviewRecap(
          input({
            recapGenAnswer: stale,
            recapGenRunId: 'current',
            recapGenPrevText: previous,
            transcriptEmpty: false
          })
        )
        expect(shown.recapGenDisplay?.id).toBe('current')
        expect(shown.recapGenDisplay?.text).toBe('')
      }),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a hollow recap completion is an error, and a null answer stays empty', () => {
    const hollow = answer({ id: 'run', text: '', streaming: false, error: null })
    const shown = resolveReviewRecap(input({ recapGenAnswer: hollow, recapGenRunId: 'run' }))
    expect(shown.recapGenDisplay?.error).toBe('Recap came back empty. Try again.')
    const missing = resolveReviewRecap(input())
    expect(missing.liveRecap).toBeNull()
    expect(missing.generatingThisPm).toBe(false)
    expect(missing.recapGenDisplay?.text).toBe('')
  })
})
