import { describe, expect, it } from 'vitest'
import { assistPrompt, heldQuestion, withContext } from './ask-context'

/** Follow-up memory holds what the person asked, not the instruction and slot token built around it. */
describe('the question kept for a follow-up', () => {
  it('is the typed words of a typed call ask', () => {
    expect(heldQuestion(withContext('What did they offer?'))).toBe('What did they offer?')
  })

  it('is one short line for the Assist button', () => {
    expect(heldQuestion(assistPrompt())).toBe('Assist me on the conversation.')
  })

  it('is left alone when there is no transcript slot', () => {
    expect(heldQuestion('Summarise this')).toBe('Summarise this')
  })
})
