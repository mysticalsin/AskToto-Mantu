import { powerMonitor } from 'electron'
import type { PowerSnapshot } from './careful-pass-runner'
import { createPowerReader } from './careful-pass-power'

/** The production power reader (Electron's monitor plus the platform probes in careful-pass-power.ts). */
export function createCarefulPassPowerReader(): () => Promise<PowerSnapshot> {
  return createPowerReader(process.platform, powerMonitor)
}
