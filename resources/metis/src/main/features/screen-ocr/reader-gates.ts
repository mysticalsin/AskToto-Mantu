/**
 * Pause signals for the background reader. Listeners install on the first look, not at import.
 * Battery saver follows the OS thermal state (and a low-power flag when the runtime has one).
 * Lock and sleep come from power events. This module does not spawn a process.
 */
import { powerMonitor } from 'electron'
import { defaultListenSamples, listenPartialIsSlow } from './listen-headroom'
import type { ReaderGateSnapshot } from './read-cadence'

type PowerEvents = {
  on(event: 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume', listener: () => void): void
  getCurrentThermalState(): string
  getSystemIdleState(idleThreshold: number): string
  isLowPowerModeEnabled?: () => boolean
}

export function createReaderGates(
  power: PowerEvents = powerMonitor,
  listen: () => readonly number[] = defaultListenSamples
): () => ReaderGateSnapshot {
  let locked = false
  let asleep = false
  let installed = false
  const install = (): void => {
    if (installed) return
    installed = true
    try {
      power.on('lock-screen', () => {
        locked = true
      })
      power.on('unlock-screen', () => {
        locked = false
      })
      power.on('suspend', () => {
        asleep = true
      })
      power.on('resume', () => {
        asleep = false
      })
    } catch {
      installed = true
    }
  }
  return () => {
    install()
    let batterySaver = false
    let lockedNow = locked
    try {
      const thermal = power.getCurrentThermalState()
      batterySaver = thermal === 'serious' || thermal === 'critical'
      if (power.isLowPowerModeEnabled?.()) batterySaver = true
      if (power.getSystemIdleState(30) === 'locked') lockedNow = true
    } catch {
      batterySaver = false
    }
    let listenHeadroomLow = false
    try {
      listenHeadroomLow = listenPartialIsSlow(listen())
    } catch {
      listenHeadroomLow = false
    }
    return { batterySaver, listenHeadroomLow, locked: lockedNow, displayAsleep: asleep }
  }
}
