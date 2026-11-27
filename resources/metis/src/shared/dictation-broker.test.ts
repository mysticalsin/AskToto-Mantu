import { describe, expect, it } from 'vitest'
import { dictationBrokerConfigured } from './dictation-broker'

describe('dictation broker slot', () => {
  it('is configured only for the Deepgram Nova-3 broker', () => {
    expect(dictationBrokerConfigured({ transport: 'broker-v1', engine: 'deepgram-nova3' })).toBe(true)
  })

  it('is not configured for legacy, another engine, or a missing profile', () => {
    expect(dictationBrokerConfigured({ transport: 'legacy', engine: 'deepgram-nova3' })).toBe(false)
    expect(dictationBrokerConfigured({ transport: 'broker-v1', engine: 'unconfigured' })).toBe(false)
    expect(dictationBrokerConfigured({ transport: 'broker-v1', engine: 'cloudflare-nova3' })).toBe(false)
    expect(dictationBrokerConfigured({ transport: 'refused', engine: 'unconfigured' })).toBe(false)
    expect(dictationBrokerConfigured(undefined)).toBe(false)
    expect(dictationBrokerConfigured(null)).toBe(false)
  })
})
