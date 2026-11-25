import { describe, expect, it } from 'vitest'
import { answerLengthInstruction } from './answer-first'

describe('answerLengthInstruction (MISC-01)', () => {
  it('turns an N sentences ask into an explicit exact-count instruction', () => {
    const line = answerLengthInstruction('Explain DNS in 2 sentences')
    expect(line).toMatch(/exactly 2 sentences/i)
    expect(answerLengthInstruction('answer in two sentences: why is the sky blue?')).toMatch(/exactly 2 sentences/i)
    expect(answerLengthInstruction('Give me a 3-sentence summary of TCP')).toMatch(/exactly 3 sentences/i)
    expect(answerLengthInstruction('one sentence on what a mutex is')).toMatch(/exactly 1 sentence\b/i)
  })

  it('handles bullets and words, and keeps a ceiling as a ceiling', () => {
    expect(answerLengthInstruction('List the risks as 3 bullets')).toMatch(/exactly 3 bullets/i)
    expect(answerLengthInstruction('Pros and cons, 4 bullet points')).toMatch(/exactly 4 bullets/i)
    expect(answerLengthInstruction('Define latency in 10 words')).toMatch(/exactly 10 words/i)
    expect(answerLengthInstruction('Summarize this in under 25 words')).toMatch(/at most 25 words/i)
    expect(answerLengthInstruction('no more than 5 sentences please')).toMatch(/at most 5 sentences/i)
  })

  it('is empty when the question names no length, and never echoes the question', () => {
    expect(answerLengthInstruction('What is the capital of France?')).toBe('')
    expect(answerLengthInstruction('Compare 2 databases for a 3 person team')).toBe('')
    expect(answerLengthInstruction('')).toBe('')
    expect(answerLengthInstruction('SECRET_TOKEN_77 in 2 sentences')).not.toContain('SECRET_TOKEN_77')
  })

  it('refuses an absurd count rather than instructing it', () => {
    expect(answerLengthInstruction('in 9999 sentences')).toBe('')
    expect(answerLengthInstruction('in 0 sentences')).toBe('')
  })
})
