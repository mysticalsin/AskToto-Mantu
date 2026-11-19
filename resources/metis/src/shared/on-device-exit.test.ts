import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import { onDeviceSwitchPatch, onDeviceUnlockedKeys } from '@shared/on-device-exit'

const chosen = {
  localLlm: { ...DEFAULT_SETTINGS.localLlm, enabled: true, useFor: { suggest: true, summary: true, vision: true } },
  brainConsolidation: { enabled: true, maxPassesPerDay: 3, preferLocal: true }
}

describe('the Settings exit for a profile that chose on-device processing', () => {
  it('only the held keys that no policy pins can be switched', () => {
    expect(onDeviceUnlockedKeys(['routingMode', 'localLlm'], [])).toEqual(['routingMode', 'localLlm'])
    expect(onDeviceUnlockedKeys(['routingMode', 'localLlm'], ['localLlm', 'provider'])).toEqual(['routingMode'])
    expect(onDeviceUnlockedKeys(['routingMode'], ['routingMode'])).toEqual([])
  })

  it('the switch writes the given keys off and leaves the others out of the patch', () => {
    expect(onDeviceSwitchPatch(chosen, ['routingMode'])).toEqual({ routingMode: 'api' })

    const patch = onDeviceSwitchPatch(chosen, ['brainConsolidation', 'localLlm'])
    expect(patch).not.toHaveProperty('routingMode')
    expect(patch.brainConsolidation).toEqual({ enabled: true, maxPassesPerDay: 3, preferLocal: false })
    expect(patch.localLlm?.useFor).toEqual({ suggest: false, summary: false, vision: false })
    expect(patch.localLlm?.enabled).toBe(false)
  })

  it('the refusal names the real control', () => {
    expect(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE).toContain('Use Company AI instead')
    expect(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE).not.toContain('Turn this off')
  })
})
