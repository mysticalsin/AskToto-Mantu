import { describe, expect, it } from 'vitest'
import { aiIsConnected } from './AiSection'

describe('an AI is connected', () => {
  it('is false until a provider, a local model, a CLI, or a key exists', () => {
    expect(aiIsConnected({})).toBe(false)
    expect(aiIsConnected({ providerReady: true })).toBe(true)
    expect(aiIsConnected({ localFallbackReady: true })).toBe(true)
    expect(aiIsConnected({ cliConnected: { dust: true } })).toBe(true)
    expect(aiIsConnected({ hasKeys: { anthropic: true } })).toBe(true)
    expect(aiIsConnected({ cliConnected: { dust: false }, hasKeys: {} })).toBe(false)
  })
})
