/**
 * Pause signals for the background reader. Listeners install on the first look, not at import.
 * Battery saver follows the OS thermal state (and a low-power flag when the runtime has one).
 * Lock and sleep come from power events. This module does not spawn a process.
 */
import { powerMonitor } from 'electron'
import { cpus, totalmem } from 'node:os'
import { computeLowResourceProfile, marketedRamGB } from '../../../shared/device-budget'
import { voiceNamesAfterStop } from '../../speaker-after-stop'
import { defaultListenSamples, listenPartialIsSlow } from './listen-headroom'
import type { ReaderGateSnapshot } from './read-cadence'

type PowerEvents = {
  on(event: 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume', listener: () => void): void
  getCurrentThermalState(): string
  getSystemIdleState(idleThreshold: number): string
  isLowPowerModeEnabled?: () => boolean
  isOnBatteryPower?: () => boolean
}

let machinePausesOnBattery: boolean | undefined

/**
 * Low-end Windows and ultra-low-end machines pause background reads on battery (the thermal signal is macOS-only).
 * Hardware does not change while the app runs, so the tier is read once: `os.cpus()` is not free on Windows.
 */
function thisMachinePausesOnBattery(): boolean {
  if (machinePausesOnBattery === undefined) {
    try {
      machinePausesOnBattery = computeLowResourceProfile(
        cpus().length,
        marketedRamGB(totalmem()),
        process.platform
      ).pauseBackgroundOcrOnBattery
    } catch {
      machinePausesOnBattery = false
    }
  }
  return machinePausesOnBattery
}

export function createReaderGates(
  power: PowerEvents = powerMonitor,
  listen: () => readonly number[] = defaultListenSamples,
  pauseOnBattery: () => boolean = thisMachinePausesOnBattery,
  /** A meeting decoded on this machine. Only cloud speech records listen partials, so lateness cannot be seen. */
  localSpeechMeeting: () => boolean = () => false,
  /**
   * The lowest tier rests for all of such a meeting. Every other machine reads on under the CPU gate: who is speaking
   * in the call window is known only from these reads.
   */
  lowestTier: () => boolean = voiceNamesAfterStop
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
    try {
      if (!batterySaver && power.isOnBatteryPower?.() === true && pauseOnBattery()) batterySaver = true
    } catch {
      // An unreadable power source is treated as mains power.
    }
    let listenHeadroomLow = false
    try {
      listenHeadroomLow = (localSpeechMeeting() && lowestTier()) || listenPartialIsSlow(listen())
    } catch {
      listenHeadroomLow = false
    }
    return { batterySaver, listenHeadroomLow, locked: lockedNow, displayAsleep: asleep }
  }
}
