import { describe, expect, it } from 'vitest'
import type { AnswerState } from '../state'
import { questionAtStop } from './useLastQuestion'

function answer(over: Partial<AnswerState> = {}): AnswerState {
  return { id: 'run-1', text: '', streaming: true, error: null, prompt: 'What is two plus two?', ...over }
}

const nothingTyped = { id: null, text: '' }

describe('questionAtStop', () => {
  it('keeps the question still being answered, under its label when it has one', () => {
    expect(questionAtStop(answer(), null, nothingTyped)).toEqual({ id: 'run-1', question: 'What is two plus two?' })
    expect(questionAtStop(answer({ label: 'What to say next' }), null, nothingTyped)?.question).toBe('What to say next')
  })

  it('keeps the typed question of a call, as typed, not the prompt that carries the transcript', () => {
    const suggest = answer({ id: 'run-2', prompt: 'the question and the transcript slot' })
    expect(questionAtStop(null, suggest, { id: 'run-2', text: 'Who signs it?' })).toEqual({
      id: 'run-2',
      question: 'Who signs it?'
    })
  })

  it('keeps nothing for a finished answer or an automatic suggestion', () => {
    expect(questionAtStop(answer({ streaming: false }), null, nothingTyped)).toBeNull()
    expect(questionAtStop(null, answer({ id: 'auto' }), { id: 'run-2', text: 'Who signs it?' })).toBeNull()
  })
})
