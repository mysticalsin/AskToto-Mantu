import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AnswerState } from '../../state'
import { LastQuestion } from './LastQuestion'

function html(over: Partial<AnswerState>): string {
  const answer: AnswerState = { id: 'run-1', text: '', streaming: false, error: null, prompt: '', ...over }
  return renderToStaticMarkup(createElement(LastQuestion, { asked: { question: 'Who signs it?', answer } }))
}

describe('LastQuestion', () => {
  it('is a labelled section with the question and the answer so far', () => {
    const out = html({ text: 'The buyer signs.' })
    expect(out).toMatch(/<section aria-labelledby="([^"]+)"[^>]*><div id="\1"/)
    expect(out).toContain('Your last question')
    expect(out).toContain('Who signs it?')
    expect(out).toContain('The buyer signs.')
  })

  it('shows no earlier text while the first words are awaited', () => {
    expect(html({ text: 'An earlier answer.', streaming: true, awaitingFirst: true })).not.toContain(
      'An earlier answer.'
    )
  })

  it('says that the person stopped it, with or without some words', () => {
    const stopped = { completion: 'incomplete', stoppedByUser: true } as const
    expect(html({ ...stopped, text: 'The buyer' })).toContain('Stopped. Partial answer.')
    expect(html(stopped)).toContain('Stopped before an answer.')
    expect(html({ ...stopped, streaming: true })).not.toContain('Stopped')
  })

  it('shows why the answer failed', () => {
    expect(html({ error: 'The request failed.' })).toContain('The request failed.')
  })
})
