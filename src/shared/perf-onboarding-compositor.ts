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

/** The preload bridge. Null unless a kill switch is exactly on, so the page cannot invent one. */
export function metisPerfFlags(
  env: { readonly [key: string]: string | undefined },
  argv: readonly string[] | undefined
): { idleOrbOff?: true; onboardingCompositorOff?: true } | null {
  const idleOrbOff = idleOrbCadenceOff({ envValue: env[IDLE_ORB_OFF_ENV], argv })
  const compositorOff = onboardingCompositorOff({
    envValue: env[ONBOARDING_COMPOSITOR_OFF_ENV],
    argv
  })
  if (!idleOrbOff && !compositorOff) return null
  return {
    ...(idleOrbOff ? { idleOrbOff: true as const } : {}),
    ...(compositorOff ? { onboardingCompositorOff: true as const } : {})
  }
}
