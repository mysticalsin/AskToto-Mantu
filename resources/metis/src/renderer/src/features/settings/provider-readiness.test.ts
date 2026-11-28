import { describe, expect, it } from 'vitest'
import { effectiveProviderPriority, hasApiProvider, pickReadyProvider } from './provider-readiness'

describe('effectiveProviderPriority: the Priority control reads CLI first until an API provider exists', () => {
  it('shows CLI when no API provider is configured, even though the stored default is api', () => {
    expect(effectiveProviderPriority({ providerPriority: 'api', hasKeys: {} })).toBe('cli')
    expect(effectiveProviderPriority({ providerPriority: 'api' })).toBe('cli')
  })

  it('a CLI, the on-device model or Dust alone is not an API provider', () => {
    const s = { providerPriority: 'api' as const, hasKeys: { 'claude-cli': true, local: true, dust: true } }
    expect(hasApiProvider(s)).toBe(false)
    expect(effectiveProviderPriority(s)).toBe('cli')
  })

  it('once an API key exists the saved choice rules, both ways', () => {
    expect(effectiveProviderPriority({ providerPriority: 'api', hasKeys: { anthropic: true } })).toBe('api')
    expect(effectiveProviderPriority({ providerPriority: 'cli', hasKeys: { anthropic: true } })).toBe('cli')
  })

  it('a key the organisation does not allow does not count', () => {
    const s = { providerPriority: 'api' as const, hasKeys: { anthropic: true }, allowedProviders: ['claude-cli'] }
    expect(hasApiProvider(s)).toBe(false)
    expect(effectiveProviderPriority(s)).toBe('cli')
  })

  it('a key for a provider Métis no longer offers does not count', () => {
    const s = { providerPriority: 'api' as const, hasKeys: { nvidia: true, grok: true, groq: true } }
    expect(hasApiProvider(s)).toBe(false)
    expect(effectiveProviderPriority(s)).toBe('cli')
  })
})

describe('pickReadyProvider skips providers the product no longer offers', () => {
  it('prefers a kept key over a removed one, and never lands on the removed one', () => {
    expect(pickReadyProvider('anthropic', { nvidia: true, openai: true }, {}, '', {}, null)).toBe('openai')
    expect(pickReadyProvider('anthropic', { nvidia: true, grok: true }, {}, '', {}, null)).toBe('anthropic')
  })

  it('does not use a removed id when that is the only provider the organisation lists', () => {
    expect(pickReadyProvider('anthropic', { nvidia: true }, {}, '', {}, ['nvidia'])).toBe('cloudflare')
  })
})
