import { afterEach, describe, expect, it, vi } from 'vitest'

const os = vi.hoisted(() => ({ cpus: vi.fn(), totalmem: vi.fn() }))
vi.mock('node:os', () => ({ cpus: os.cpus, totalmem: os.totalmem }))

import { rendererDeviceTier } from './renderer-device-tier'

const GB = 1024 ** 3
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor

/** A fresh module, so the memo starts empty, under the given platform and hardware. */
async function fresh(platform: NodeJS.Platform, cores: number, ramGB: number) {
  vi.resetModules()
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform })
  os.cpus.mockReturnValue(Array.from({ length: cores }, () => ({})))
  os.totalmem.mockReturnValue(ramGB * GB)
  return import('./renderer-device-tier')
}

afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform)
  vi.clearAllMocks()
  os.cpus.mockReset()
  os.totalmem.mockReset()
})

describe('rendererDeviceTier', () => {
  it('004-US2-AS1: the renderer is told every tier on win32', () => {
    for (const tier of ['ultra-low-end', 'low-end', 'mid-range', 'high-end'] as const) {
      expect(rendererDeviceTier('win32', tier)).toBe(tier)
    }
  })

  it('004-US2-AS9: other platforms are told ultra-low-end only, and keep the navigator heuristic otherwise', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(rendererDeviceTier(platform, 'ultra-low-end')).toBe('ultra-low-end')
      for (const tier of ['low-end', 'mid-range', 'high-end'] as const) {
        expect(rendererDeviceTier(platform, tier)).toBeUndefined()
      }
    }
  })
})

describe('rendererDeviceTierArgs', () => {
  it('004-US2-AS6: a 4-core 8 GB Windows laptop gets the low-end tier argument', async () => {
    const { rendererDeviceTierArgs } = await fresh('win32', 4, 8)
    expect(rendererDeviceTierArgs()).toEqual(['--metis-device-tier=low-end'])
  })

  it('004-US2-AS6: a 2-core 4 GB Windows laptop gets the ultra-low-end tier argument', async () => {
    const { rendererDeviceTierArgs } = await fresh('win32', 2, 4)
    expect(rendererDeviceTierArgs()).toEqual(['--metis-device-tier=ultra-low-end'])
  })

  it('004-US2-AS6: macOS and Linux above ultra-low-end get no argument', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const { rendererDeviceTierArgs } = await fresh(platform, 4, 8)
      expect(rendererDeviceTierArgs()).toEqual([])
    }
  })

  it('004-US2-AS9: a 2-core 4 GB Mac or Linux machine gets the ultra-low-end tier argument', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const { rendererDeviceTierArgs } = await fresh(platform, 2, 4)
      expect(rendererDeviceTierArgs()).toEqual(['--metis-device-tier=ultra-low-end'])
    }
  })

  it('004-US2-AS6: is computed once per process and hands each caller its own copy', async () => {
    const { rendererDeviceTierArgs } = await fresh('win32', 4, 8)
    const first = rendererDeviceTierArgs()
    first.push('--mutated-by-a-caller')
    expect(rendererDeviceTierArgs()).toEqual(['--metis-device-tier=low-end'])
    expect(os.cpus).toHaveBeenCalledTimes(1)
    expect(os.totalmem).toHaveBeenCalledTimes(1)
  })

  it('004-US2-AS6: gives no argument when the hardware probe throws', async () => {
    const { rendererDeviceTierArgs } = await fresh('win32', 4, 8)
    os.cpus.mockImplementation(() => {
      throw new Error('no cpus')
    })
    expect(rendererDeviceTierArgs()).toEqual([])
  })
})
