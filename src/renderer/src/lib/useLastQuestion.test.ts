import { describe, expect, it, vi } from 'vitest'
import type { AnswerState } from '../state'
import { mountComponent } from '../test-helpers/hook-runtime'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

import { questionAtStop, useLastQuestion } from './useLastQuestion'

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

describe('useLastQuestion', () => {
  const typed = { id: 'run-2', text: 'Who signs it?' }
  const readTyped = (): typeof typed => typed
  let last: ReturnType<typeof useLastQuestion>
  function Page({ suggest, onPage }: { suggest: Parameters<typeof useLastQuestion>[1]; onPage: boolean }): null {
    last = useLastQuestion(null, suggest, readTyped, onPage)
    return null
  }

  it('stops a suggestion for the call that ended, and lets the typed question run on until the page is left', () => {
    const cancel = vi.fn()
    const page = mountComponent(Page, { suggest: { answer: answer({ id: 'auto' }), cancel }, onPage: false })
    last.pin()
    expect(cancel).toHaveBeenCalledTimes(1)
    page.update({ onPage: true })
    expect(last.shown).toBeNull()

    page.update({ suggest: { answer: answer({ id: 'run-2', text: 'The buyer' }), cancel }, onPage: false })
    last.pin()
    page.update({ onPage: true })
    expect(last.shown).toMatchObject({ question: 'Who signs it?', answer: { text: 'The buyer' } })
    expect(cancel).toHaveBeenCalledTimes(1)
    page.update({ onPage: false })
    page.update({ onPage: true })
    expect(last.shown).toBeNull()
    page.unmount()
  })
})
