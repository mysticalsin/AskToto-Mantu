import { describe, expect, it } from 'vitest'
import { prettyModel } from './ai-section-labels'

describe('prettyModel', () => {
  it('names GPT-6 and later GPT models, and not the open gpt-oss ones', () => {
    expect(prettyModel('gpt-6-luna', 'openai', 'base')).toBe('GPT')
    expect(prettyModel('openai/gpt-6.1-terra', 'openrouter', 'think')).toBe('GPT')
    expect(prettyModel('openai/gpt-oss-20b', 'groq', 'base')).toBe('the fast model')
  })
})
