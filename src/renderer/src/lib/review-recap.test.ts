import { describe, expect, it } from 'vitest'
import type { AnswerState } from '../state'
import { resolveReviewRecap, type ReviewRecapInput } from './review-recap'

function answer(over: Partial<AnswerState> = {}): AnswerState {
  return {
    id: 'run-1',
    text: 'Synthetic notes.',
    streaming: true,
    error: null,
    prompt: 'Summarize this meeting.',
    ...over
  }
}

function input(over: Partial<ReviewRecapInput> = {}): ReviewRecapInput {
  return {
    pastMeeting: null,
    recapGenTargetFile: null,
    recapGenAnswer: null,
    recapGenRunId: '',
    recapGenPrevText: '',
    liveAnswer: null,
    liveRecapRunId: '',
    transcriptEmpty: false,
    ...over
  }
}

describe('resolveReviewRecap live summary', () => {
  it('gives an empty live recap when the answer is not this meeting recap', () => {
    const ask = answer({ id: 'ask-2-plus-2', text: '4', streaming: false, completion: 'complete' })
    const result = resolveReviewRecap(input({ liveAnswer: ask, liveRecapRunId: 'run-recap', transcriptEmpty: false }))
    expect(result.liveRecap).toBeNull()
  })

  it('gives an empty live recap when the transcript is empty, even if the id matches', () => {
    const streaming = answer({ id: 'run-recap', text: '4', streaming: true })
    const result = resolveReviewRecap(
      input({ liveAnswer: streaming, liveRecapRunId: 'run-recap', transcriptEmpty: true })
    )
    expect(result.liveRecap).toBeNull()
  })

  it('hides the previous answer while this recap is still awaiting its first token', () => {
    const carried = answer({ id: 'run-recap', text: '4', streaming: true, awaitingFirst: true })
    const result = resolveReviewRecap(
      input({ liveAnswer: carried, liveRecapRunId: 'run-recap', transcriptEmpty: false })
    )
    expect(result.liveRecap).toBeNull()
  })

  it('still shows a recap that failed before its first token', () => {
    const failed = answer({
      id: 'run-recap',
      text: '',
      streaming: false,
      awaitingFirst: true,
      error: 'The summary stopped before it started.',
      completion: 'incomplete'
    })
    const result = resolveReviewRecap(
      input({ liveAnswer: failed, liveRecapRunId: 'run-recap', transcriptEmpty: false })
    )
    expect(result.liveRecap).toBe(failed)
    expect(result.displayedRecapStatus).toBe('incomplete')
  })

  it('returns the streaming recap unchanged when the id matches and the transcript has speech', () => {
    const streaming = answer({ id: 'run-recap', text: 'Partial synthetic summary', streaming: true })
    const result = resolveReviewRecap(
      input({ liveAnswer: streaming, liveRecapRunId: 'run-recap', transcriptEmpty: false })
    )
    expect(result.liveRecap).toBe(streaming)
  })

  it('does not treat a blank recap id as a match', () => {
    const ask = answer({ id: '', text: '4', streaming: false })
    const result = resolveReviewRecap(input({ liveAnswer: ask, liveRecapRunId: '', transcriptEmpty: false }))
    expect(result.liveRecap).toBeNull()
  })

  it('gives an empty live recap when the answer slot is empty', () => {
    const result = resolveReviewRecap(input({ liveAnswer: null, liveRecapRunId: 'run-recap', transcriptEmpty: false }))
    expect(result.liveRecap).toBeNull()
  })

  it('does not mark Review incomplete from an ask that is not this meeting recap', () => {
    const ask = answer({ id: 'ask-2-plus-2', text: '4', streaming: false, completion: 'incomplete' })
    const result = resolveReviewRecap(input({ liveAnswer: ask, liveRecapRunId: 'run-recap', transcriptEmpty: false }))
    expect(result.liveRecap).toBeNull()
    expect(result.displayedRecapStatus).toBeUndefined()
  })

  it('keeps an incomplete status only for this meeting recap', () => {
    const recap = answer({ id: 'run-recap', text: '', streaming: false, completion: 'incomplete' })
    const result = resolveReviewRecap(input({ liveAnswer: recap, liveRecapRunId: 'run-recap', transcriptEmpty: false }))
    expect(result.liveRecap).toBe(recap)
    expect(result.displayedRecapStatus).toBe('incomplete')
  })

  it('keeps a past-meeting placeholder and does not adopt a foreign ask', () => {
    const foreign = answer({ id: 'ask-2-plus-2', text: '4', streaming: false, completion: 'complete' })
    const carried = answer({ id: 'gen-1', text: 'Older synthetic notes.', streaming: true })
    const result = resolveReviewRecap(
      input({
        pastMeeting: { file: 'notes/synthetic.md', recapStatus: 'complete' },
        recapGenTargetFile: 'notes/synthetic.md',
        recapGenAnswer: carried,
        recapGenRunId: 'gen-1',
        recapGenPrevText: 'Older synthetic notes.',
        liveAnswer: foreign,
        liveRecapRunId: 'run-recap',
        transcriptEmpty: true
      })
    )
    expect(result.generatingThisPm).toBe(true)
    expect(result.displayedRecapStatus).toBeUndefined()
    expect(result.recapGenDisplay).toEqual({
      id: 'gen-1',
      text: '',
      streaming: true,
      error: null,
      prompt: ''
    })
    expect(result.liveRecap).toBeNull()
  })

  it('still turns a hollow saved-meeting recap into an error and leaves the live ask out', () => {
    const foreign = answer({ id: 'ask-2-plus-2', text: '4', streaming: false })
    const hollow = answer({ id: 'gen-1', text: '', streaming: false, error: null, prompt: '' })
    const result = resolveReviewRecap(
      input({
        pastMeeting: { file: 'notes/synthetic.md' },
        recapGenTargetFile: 'notes/synthetic.md',
        recapGenAnswer: hollow,
        recapGenRunId: 'gen-1',
        liveAnswer: foreign,
        liveRecapRunId: 'run-recap',
        transcriptEmpty: false
      })
    )
    expect(result.generatingThisPm).toBe(true)
    expect(result.recapGenDisplay?.error).toBe('Recap came back empty. Try again.')
    expect(result.liveRecap).toBeNull()
  })
})

describe('resolveReviewRecap, the just-ended meeting opened from History while its summary is written', () => {
  const streaming = answer({ id: 'run-recap', text: 'Partial synthetic summary' })
  const opened = (over: Partial<ReviewRecapInput> = {}): ReviewRecapInput =>
    input({
      pastMeeting: { file: 'a.md', recap: '' },
      savedPath: '/synthetic/meetings/a.md',
      liveAnswer: streaming,
      liveRecapRunId: 'run-recap',
      ...over
    })

  it('shows the summary being written for that file', () => {
    const result = resolveReviewRecap(opened())
    expect(result.ownRecap).toBe(true)
    expect(result.liveRecap).toBe(streaming)
  })

  it('is the page of that summary from the request on, before the first word and without the older text', () => {
    const asked = answer({ id: 'run-recap', text: 'An older summary.', awaitingFirst: true })
    const result = resolveReviewRecap(opened({ liveAnswer: asked }))
    expect(result.ownRecap).toBe(true)
    expect(result.liveRecap).toEqual({ ...asked, text: '' })
  })

  it('takes the page back when the summary is written a second time over a saved one', () => {
    const pastMeeting = { file: 'a.md', recap: 'Saved.', recapStatus: 'incomplete' as const }
    const result = resolveReviewRecap(opened({ pastMeeting }))
    expect(result.ownRecap).toBe(true)
    expect(result.displayedRecapStatus).toBeUndefined()
  })

  it('gives the page to the file once the run ended and the file holds the summary', () => {
    const done = answer({ id: 'run-recap', text: 'Written.', streaming: false, completion: 'complete' })
    const pastMeeting = { file: 'a.md', recap: 'Written.', recapStatus: 'complete' as const }
    const result = resolveReviewRecap(opened({ liveAnswer: done, pastMeeting }))
    expect(result.ownRecap).toBe(false)
    expect(result.displayedRecapStatus).toBe('complete')
  })

  it('says so when that summary broke off and the file holds none', () => {
    const cut = answer({ id: 'run-recap', text: 'Half', streaming: false, completion: 'incomplete' })
    const result = resolveReviewRecap(opened({ liveAnswer: cut }))
    expect(result.ownRecap).toBe(true)
    expect(result.displayedRecapStatus).toBe('incomplete')
  })

  it('never shows it on another meeting, or before the meeting has a file', () => {
    expect(resolveReviewRecap(opened({ pastMeeting: { file: 'b.md', recap: '' } })).ownRecap).toBe(false)
    expect(resolveReviewRecap(opened({ savedPath: null })).ownRecap).toBe(false)
  })
})
