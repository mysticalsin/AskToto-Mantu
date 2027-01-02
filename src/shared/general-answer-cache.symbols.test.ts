import { describe, expect, it } from 'vitest'
import { canonicalizeGeneralPrompt } from './general-answer-cache'

describe('two different questions never share a saved answer', () => {
  it.each([
    ["what does ':' mean in python", "what does ';' mean in python"],
    ['what does ?? mean in c#', 'what does ?: mean in c#'],
    ['what does ! mean in bash', 'what does ? mean in bash'],
    ['what does !important mean in css', 'what does important mean in css'],
    ['explain the ?. operator', 'explain the . operator'],
    ['what is std::vector', 'what is std vector'],
    ['what is 10⁶ bytes', 'what is 106 bytes']
  ])('%s / %s', (a, b) => {
    expect(canonicalizeGeneralPrompt(a)).not.toBe(canonicalizeGeneralPrompt(b))
  })

  it('still ignores the punctuation around words', () => {
    expect(canonicalizeGeneralPrompt('What is "REST", exactly ?')).toBe('what is rest exactly')
    expect(canonicalizeGeneralPrompt('Explain OPEX.')).toBe('explain opex')
  })
})
