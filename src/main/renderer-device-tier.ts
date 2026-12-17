/**
 * renderer-device-tier.ts: the device tier main tells a renderer about (004 FR-002). Every tier on Windows; on other
 * platforms only ultra-low-end (004 FR-009, FR-014 apply on every OS), so they otherwise keep the navigator heuristic.
 * Imports node:os and @shared only, so any window module can use it without an import cycle.
 */
import { cpus, totalmem } from 'node:os'
import { computeLowResourceProfile, marketedRamGB } from '@shared/device-budget'
import { deviceTierArg, type DeviceTier } from '@shared/perf-onboarding-compositor'

/**
 * The tier the renderer is told about: every tier on Windows, only ultra-low-end elsewhere. A 4 GB Mac otherwise never
 * skips partial decodes (FR-009), since the navigator check only drives visuals.
 */
export function rendererDeviceTier(platform: NodeJS.Platform, tier: DeviceTier): DeviceTier | undefined {
  return platform === 'win32' || tier === 'ultra-low-end' ? tier : undefined
}

let memo: string[] | undefined

/**
 * The launch arguments that carry the device tier to a window's preload: `[--metis-device-tier=<tier>]` on
 * Windows or on an ultra-low-end device anywhere, `[]` otherwise or when the profile cannot be computed. Computed
 * once per process.
 */
export function rendererDeviceTierArgs(): string[] {
  if (!memo) {
    try {
      const tier = rendererDeviceTier(
        process.platform,
        computeLowResourceProfile(cpus().length, marketedRamGB(totalmem()), process.platform).tier
      )
      memo = tier ? [deviceTierArg(tier)] : []
    } catch {
      memo = []
    }
  }
  // A copy: callers hand it to window options, and one that appends must not change the next window's arguments.
  return [...memo]
}
