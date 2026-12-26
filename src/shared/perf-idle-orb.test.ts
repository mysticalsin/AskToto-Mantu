import { describe, expect, it } from 'vitest'
import { IDLE_ORB_OFF_ARG, idleOrbCadenceOff } from './perf-idle-orb'

describe('idle orb kill switch', () => {
  it('is on only for the exact env value, the launch argument, or the bridge', () => {
    expect(idleOrbCadenceOff({ envValue: '1' })).toBe(true)
    expect(idleOrbCadenceOff({ argv: ['node', IDLE_ORB_OFF_ARG] })).toBe(true)
    expect(idleOrbCadenceOff({ bridged: true })).toBe(true)
    expect(idleOrbCadenceOff({})).toBe(false)
    expect(idleOrbCadenceOff({ bridged: false })).toBe(false)
    expect(idleOrbCadenceOff({ envValue: undefined, argv: [] })).toBe(false)
    for (const envValue of ['', '0', 'true', 'yes', ' 1', '1 ', '1\n', 'off']) {
      expect(idleOrbCadenceOff({ envValue })).toBe(false)
    }
    expect(idleOrbCadenceOff({ argv: [`${IDLE_ORB_OFF_ARG}=1`] })).toBe(false)
    expect(idleOrbCadenceOff({ argv: ['--metis-perf-idle-orb-on'] })).toBe(false)
  })
})
