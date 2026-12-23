import { IDLE_ORB_OFF_ENV, idleOrbCadenceOff } from './perf-idle-orb'

/**
 * Kill switch for the post-onboarding compositor settle.
 * `METIS_PERF_ONBOARDING_COMPOSITOR_OFF=1` restores poster-only removal.
 * Main forwards that exact value as a launch argument because a sandboxed page cannot see process.env.
 */

export const ONBOARDING_COMPOSITOR_OFF_ENV = 'METIS_PERF_ONBOARDING_COMPOSITOR_OFF'
export const ONBOARDING_COMPOSITOR_OFF_ARG = '--metis-perf-onboarding-compositor-off'

export interface OnboardingCompositorSources {
  envValue?: string
  argv?: readonly string[]
  bridged?: boolean
}

/** True only for the exact env value `1`, the launch argument, or the preload bridge. */
export function onboardingCompositorOff(sources: OnboardingCompositorSources = {}): boolean {
  if (sources.bridged === true) return true
  if (sources.envValue === '1') return true
  return sources.argv?.includes(ONBOARDING_COMPOSITOR_OFF_ARG) === true
}

/** Device tiers main computes from cores and RAM (`computeLowResourceProfile`). Main hands it to the page by argument. */
export const DEVICE_TIERS = ['ultra-low-end', 'low-end', 'mid-range', 'high-end'] as const
export type DeviceTier = (typeof DEVICE_TIERS)[number]
export const DEVICE_TIER_ARG_PREFIX = '--metis-device-tier='

/** The launch argument main passes to a window so its renderer knows the device tier. */
export function deviceTierArg(tier: DeviceTier): string {
  return `${DEVICE_TIER_ARG_PREFIX}${tier}`
}

/** The tier in the launch arguments, or undefined when absent or not a known tier. */
export function parseDeviceTierArg(argv: readonly string[] | undefined): DeviceTier | undefined {
  const raw = argv?.find((a) => a.startsWith(DEVICE_TIER_ARG_PREFIX))?.slice(DEVICE_TIER_ARG_PREFIX.length)
  return DEVICE_TIERS.find((t) => t === raw)
}

/** True for the tiers that get the light overlay: low-end and ultra-low-end. */
export function isLowDeviceTier(tier: DeviceTier | undefined): boolean {
  return tier === 'low-end' || tier === 'ultra-low-end'
}

let softwareRendering = false

/** The page found that it draws without a graphics card. Cores and memory cannot show that. */
export function noteSoftwareRendering(on: boolean): void {
  softwareRendering = on
}

/**
 * The tier the preload bridged to this page (`window.metisPerf.deviceTier`), or undefined in other windows and tests.
 * A page that draws in software is at most low-end.
 */
export function readBridgedDeviceTier(host: object = globalThis): DeviceTier | undefined {
  const raw = (host as { metisPerf?: { deviceTier?: unknown } }).metisPerf?.deviceTier
  const tier = DEVICE_TIERS.find((t) => t === raw)
  return softwareRendering && tier !== 'ultra-low-end' ? 'low-end' : tier
}

/**
 * The preload bridge. Null unless a kill switch is exactly on or main passed a valid device tier,
 * so the page cannot invent one.
 */
export function metisPerfFlags(
  env: { readonly [key: string]: string | undefined },
  argv: readonly string[] | undefined
): { idleOrbOff?: true; onboardingCompositorOff?: true; deviceTier?: DeviceTier } | null {
  const idleOrbOff = idleOrbCadenceOff({ envValue: env[IDLE_ORB_OFF_ENV], argv })
  const compositorOff = onboardingCompositorOff({
    envValue: env[ONBOARDING_COMPOSITOR_OFF_ENV],
    argv
  })
  const deviceTier = parseDeviceTierArg(argv)
  if (!idleOrbOff && !compositorOff && !deviceTier) return null
  return {
    ...(deviceTier ? { deviceTier } : {}),
    ...(idleOrbOff ? { idleOrbOff: true as const } : {}),
    ...(compositorOff ? { onboardingCompositorOff: true as const } : {})
  }
}
