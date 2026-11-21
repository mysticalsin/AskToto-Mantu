import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COLD_CALL_COACHING_PROMPT } from '@shared/prompts'
import { coachAskModel } from './coach-ask-model'

const OPUS = /(^|[^a-z0-9])opus([^a-z0-9]|$)/i

describe('coach ask model', () => {
  it('does not send Opus when OpenAI is saved as claude-opus-4-8 for a cold-call coach', () => {
    const model = coachAskModel(
      'openai',
      'base',
      'claude-opus-4-8',
      `${COLD_CALL_COACHING_PROMPT}\n\nTranscript:\n"""\nhello\n"""`,
      { providerModels: { openai: 'claude-opus-4-8' } }
    )
    expect(model).not.toMatch(OPUS)
    expect(model.length).toBeGreaterThan(0)
  })

  it('leaves a non-coach ask on the guardrail result', () => {
    const model = coachAskModel('openai', 'base', 'claude-opus-4-8', 'What is the status?', {
      providerModels: { openai: 'claude-opus-4-8' }
    })
    expect(model).toBe('claude-opus-4-8')
  })

  it('is what the ask path in main uses', () => {
    const source = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8')
    expect(source.includes('coachAskModel(')).toBe(true)
  })
})
