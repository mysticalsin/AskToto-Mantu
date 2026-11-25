/**
 * Power state for the careful pass (battery, low-power mode, thermal pressure), read without a native module.
 *
 *  - macOS: `pmset -g batt` (source and charge), `pmset -g` (low power mode), Electron's thermal state;
 *  - Windows: Electron's battery flag and a one-line CIM query for the charge (battery saver is not readable without a
 *    native call, so it is left unknown and the battery rule still applies);
 *  - Linux: Electron's battery flag and `/sys/class/power_supply/BAT*`/capacity.
 * An unreadable charge on battery is reported as unknown, which the runner treats as "not enough" (it waits for AC
 * power). Pure parsers are exported for tests; the reader caches for 30 seconds so a pass polls cheaply between windows.
 */
import { readFile, readdir } from 'node:fs/promises'
import { readToolOutput } from './infra/process/tool-output'
import type { PowerSnapshot } from './careful-pass-runner'

export function parsePmsetBatt(text: string): { onBattery: boolean; percent?: number } {
  const onBattery = /Now drawing from 'Battery Power'/i.test(text)
  const m = /(\d{1,3})%/.exec(text)
  return { onBattery, ...(m ? { percent: Math.min(100, Number(m[1])) } : {}) }
}

export function parsePmsetLowPower(text: string): boolean {
  return /^\s*lowpowermode\s+1\s*$/im.test(text)
}

interface PowerMonitorLike {
  isOnBatteryPower?: () => boolean
  getCurrentThermalState?: () => string
}

export function createPowerReader(
  platform: NodeJS.Platform,
  monitor: PowerMonitorLike,
  now: () => number = Date.now,
  exec: (file: string, args: string[]) => Promise<string> = readToolOutput
): () => Promise<PowerSnapshot> {
  let cached: { at: number; value: PowerSnapshot } | null = null
  return async () => {
    if (cached && now() - cached.at < 30_000) return cached.value
    const thermal = monitor.getCurrentThermalState?.()
    const thermalPressure = thermal === 'nominal' || thermal === 'fair' || thermal === 'serious' || thermal === 'critical' ? thermal : undefined
    let value: PowerSnapshot
    if (platform === 'darwin') {
      const batt = parsePmsetBatt(await exec('pmset', ['-g', 'batt']))
      const lowPowerMode = parsePmsetLowPower(await exec('pmset', ['-g']))
      value = { onBattery: batt.onBattery, batteryPercent: batt.percent, lowPowerMode, thermalPressure }
    } else {
      const onBattery = monitor.isOnBatteryPower?.() ?? false
      let batteryPercent: number | undefined
      if (onBattery && platform === 'win32') {
        const out = await exec('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-CimInstance Win32_Battery | Select-Object -First 1 -ExpandProperty EstimatedChargeRemaining)'
        ])
        const n = Number.parseInt(out.trim(), 10)
        if (Number.isFinite(n)) batteryPercent = Math.max(0, Math.min(100, n))
      } else if (onBattery && platform === 'linux') {
        try {
          const bat = (await readdir('/sys/class/power_supply')).find((name) => /^BAT\d/.test(name))
          const n = bat ? Number.parseInt(await readFile(`/sys/class/power_supply/${bat}/capacity`, 'utf8'), 10) : NaN
          if (Number.isFinite(n)) batteryPercent = n
        } catch {
          /* unknown */
        }
      }
      value = { onBattery, batteryPercent, thermalPressure }
    }
    cached = { at: now(), value }
    return value
  }
}
