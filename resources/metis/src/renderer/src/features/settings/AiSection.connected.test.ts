import { describe, expect, it } from 'vitest'
import {
  aiIsConnected,
  answerLanguageNote,
  customInstructionsNote,
  thinkingModeHeldNote,
  unrecognizedKeyNote
} from './AiSection'
import { profileAnswersNote } from './ProfileEditor'

describe('an AI is connected', () => {
  it('is false until a provider, a local model, a CLI, or a key exists', () => {
    expect(aiIsConnected({})).toBe(false)
    expect(aiIsConnected({ providerReady: true })).toBe(true)
    expect(aiIsConnected({ localFallbackReady: true })).toBe(true)
    expect(aiIsConnected({ cliConnected: { dust: true } })).toBe(true)
    expect(aiIsConnected({ hasKeys: { anthropic: true } })).toBe(true)
    expect(aiIsConnected({ cliConnected: { dust: false }, hasKeys: {} })).toBe(false)
  })

  it('does not say custom instructions are added until an AI is connected', () => {
    expect(customInstructionsNote(false)).toBe('No AI is connected, so this is not added to an answer yet.')
    expect(customInstructionsNote(true)).toBe('Added in front of every answer. Clear the box to add nothing extra.')
  })

  it('does not describe thinking mode as routing answers until an AI is connected', () => {
    expect(thinkingModeHeldNote()).toBe('No AI is connected, so thinking mode is not used yet.')
  })

  it('does not call an ordinary word a shared key shape', () => {
    expect(unrecognizedKeyNote('hello')).toBe(
      'This does not look like a key Métis recognizes, so it was not saved.'
    )
    expect(unrecognizedKeyNote('sk-abc123')).toBe(
      'This key shape is shared by several providers, so it was not saved.'
    )
  })

  it('does not say the answer languages are in use until an AI is connected', () => {
    expect(answerLanguageNote(false)).toBe('No AI is connected, so these languages are not used in an answer yet.')
    expect(answerLanguageNote(true)).toBeNull()
  })

  it('does not promise interview answers until an AI is connected', () => {
    expect(profileAnswersNote(false)).toBe('No AI is connected, so this is not used in an interview answer yet.')
    expect(profileAnswersNote(true)).toBe('Paste your résumé and the job post for better interview answers.')
  })
})
