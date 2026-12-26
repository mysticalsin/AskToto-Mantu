import { describe, expect, it } from 'vitest'
import { planOnDeviceStart, readFallbackFacts } from './listen-on-device-switch'

const fullBridge = (settings: () => Promise<{ localSpeechPack: string }>) => ({
  speechPackState: async () => ({
    profile: 'full' as const,
    packageProfile: { profile: 'full' as const, status: 'verified' as const }
  }),
  getSettings: settings
})

describe('resident model uses the snapshot production actually returns', () => {
  it('continues on device when a full package omits backup', async () => {
    const bridge = fullBridge(async () => ({ localSpeechPack: 'offered' }))
    const facts = await readFallbackFacts(bridge)
    expect(facts.residentModel).toBe(true)
    expect((await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: undefined, bridge })).code).toBe(
      'TRANSPORT'
    )
    expect((await planOnDeviceStart({ refusal: 'AUTH', enterpriseLive: undefined, bridge })).code).toBe('AUTH')
    expect((await planOnDeviceStart({ refusal: 'CONSENT', enterpriseLive: undefined, bridge })).code).toBeNull()
  })

  it('reads a blocked pack on that same snapshot and does not continue', async () => {
    const bridge = fullBridge(async () => ({ localSpeechPack: 'blocked' }))
    const facts = await readFallbackFacts(bridge)
    expect(facts.residentModel).toBe(true)
    expect(facts.localSpeechPack).toBe('blocked')
    expect((await planOnDeviceStart({ refusal: 'AUTH', enterpriseLive: undefined, bridge })).code).toBeNull()
  })

  it('does not continue when the pack policy cannot be read', async () => {
    const bridge = {
      speechPackState: async () => ({
        profile: 'full' as const,
        packageProfile: { profile: 'full' as const, status: 'verified' as const },
        backup: { state: 'not-applicable', bytesDone: 0, bytesTotal: 0 }
      }),
      getSettings: async () => {
        throw new Error('settings unreadable')
      }
    }
    const facts = await readFallbackFacts(bridge)
    expect(facts.residentModel).not.toBe(true)
    expect((await planOnDeviceStart({ refusal: 'TRANSPORT', enterpriseLive: undefined, bridge })).code).toBeNull()
  })
})
