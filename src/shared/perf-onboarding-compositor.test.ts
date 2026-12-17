import { describe, expect, it } from 'vitest'
import {
  deviceTierArg,
  isLowDeviceTier,
  metisPerfFlags,
  parseDeviceTierArg,
  readBridgedDeviceTier
} from './perf-onboarding-compositor'

describe('device tier bridge (004-US2-AS1)', () => {
  it('004-US2-AS1: metisPerfFlags parses --metis-device-tier for every known tier', () => {
    for (const tier of ['ultra-low-end', 'low-end', 'mid-range', 'high-end'] as const) {
      expect(metisPerfFlags({}, [deviceTierArg(tier)])).toEqual({ deviceTier: tier })
    }
  })

  it('004-US2-AS1: metisPerfFlags ignores an unknown, empty or malformed tier value', () => {
    expect(metisPerfFlags({}, ['--metis-device-tier=turbo'])).toBeNull()
    expect(metisPerfFlags({}, ['--metis-device-tier='])).toBeNull()
    expect(metisPerfFlags({}, ['--metis-device-tier'])).toBeNull()
    expect(metisPerfFlags({}, ['--metis-device-tier=LOW-END'])).toBeNull()
    expect(parseDeviceTierArg(['--metis-device-tier=low-end '])).toBeUndefined()
  })

  it('004-US2-AS1: metisPerfFlags is still null when nothing is set', () => {
    expect(metisPerfFlags({}, [])).toBeNull()
    expect(metisPerfFlags({}, undefined)).toBeNull()
    expect(metisPerfFlags({}, ['--other'])).toBeNull()
  })

  it('004-US2-AS1: the tier rides along with the kill switches', () => {
    expect(metisPerfFlags({ METIS_PERF_IDLE_ORB_OFF: '1' }, ['--x', deviceTierArg('low-end')])).toEqual({
      idleOrbOff: true,
      deviceTier: 'low-end'
    })
  })

  it('004-US2-AS1: isLowDeviceTier is true only for low-end and ultra-low-end', () => {
    expect(isLowDeviceTier('low-end')).toBe(true)
    expect(isLowDeviceTier('ultra-low-end')).toBe(true)
    expect(isLowDeviceTier('mid-range')).toBe(false)
    expect(isLowDeviceTier('high-end')).toBe(false)
    expect(isLowDeviceTier(undefined)).toBe(false)
  })

  it('004-US2-AS1: readBridgedDeviceTier reads window.metisPerf.deviceTier and rejects junk', () => {
    expect(readBridgedDeviceTier({ metisPerf: { deviceTier: 'low-end' } })).toBe('low-end')
    expect(readBridgedDeviceTier({ metisPerf: { deviceTier: 'bogus' } })).toBeUndefined()
    expect(readBridgedDeviceTier({ metisPerf: {} })).toBeUndefined()
    expect(readBridgedDeviceTier({})).toBeUndefined()
  })
})
