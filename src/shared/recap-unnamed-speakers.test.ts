import { describe, expect, it } from 'vitest'
import { RECAP_PROMPT, SUMMARY_PROMPT } from './prompts'

// The summary is written at Stop, before the voices are told apart: several people are then all "Them".
describe('a summary of lines that name nobody', () => {
  it.each([
    ['recap', RECAP_PROMPT],
    ['summary', SUMMARY_PROMPT]
  ])('%s prompt forbids giving an unnamed line to a named person', (_id, prompt) => {
    expect(prompt).toContain('may be several different people')
    expect(prompt).toContain('omit Owner')
  })
})
