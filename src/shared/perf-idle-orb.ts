/**
 * Kill switch for the idle-orb cadence (MF-104).
 * `METIS_PERF_IDLE_ORB_OFF=1` restores the previous resting rates.
 * Main forwards that exact value as a launch argument because a sandboxed page cannot see process.env.
 * A page cannot add the argument itself.
 */

export const IDLE_ORB_OFF_ENV = 'METIS_PERF_IDLE_ORB_OFF'
export const IDLE_ORB_OFF_ARG = '--metis-perf-idle-orb-off'

export interface IdleOrbSources {
  envValue?: string
  argv?: readonly string[]
  bridged?: boolean
}

/** True only for the exact env value `1`, the launch argument, or the preload bridge. */
export function idleOrbCadenceOff(sources: IdleOrbSources = {}): boolean {
  if (sources.bridged === true) return true
  if (sources.envValue === '1') return true
  return sources.argv?.includes(IDLE_ORB_OFF_ARG) === true
}
