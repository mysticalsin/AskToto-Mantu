/**
 * Power state for the careful pass (battery, low-power mode, thermal pressure), read without a native module.
 *
 *  - macOS: `/usr/bin/pmset -g batt` (source and charge), `/usr/bin/pmset -g` (low power), Electron thermal state;
 *  - Windows: Electron's battery flag and a one-line CIM query for the charge (battery saver is not readable without a
 *    native call, so it is left unknown and the battery rule still applies);
 *  - Linux: Electron's battery flag and `/sys/class/power_supply/BAT*`/capacity.
 * An unreadable charge on battery is reported as unknown, which the runner treats as "not enough" (it waits for AC
 * power). Pure parsers are exported for tests; the reader caches for 30 seconds so a pass polls cheaply between
 * windows. macOS uses `/usr/bin/pmset` and Windows uses the System32 powershell pin. Both get `childEnv()`, so a
 * planted binary cannot read provider keys from the parent environment.
 */
import { readFile, readdir } from 'node:fs/promises'
import type { PowerSnapshot } from './careful-pass-runner'
import { childEnv } from './child-env'
import { readToolOutput } from './infra/process/tool-output'
import { WINDOWS_POWERSHELL } from './win-security'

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

const PMSET = '/usr/bin/pmset'
const WIN_CHARGE_QUERY =
  '(Get-CimInstance Win32_Battery | Select-Object -First 1 -ExpandProperty EstimatedChargeRemaining)'

type PowerProbe = (file: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string>

function defaultPowerProbe(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return readToolOutput(file, args, 5_000, { env })
}

function knownThermal(thermal: string | undefined): PowerSnapshot['thermalPressure'] {
  if (thermal === 'nominal' || thermal === 'fair' || thermal === 'serious' || thermal === 'critical') return thermal
  return undefined
}

export function createPowerReader(
  platform: NodeJS.Platform,
  monitor: PowerMonitorLike,
  now: () => number = Date.now,
  exec: PowerProbe = defaultPowerProbe
): () => Promise<PowerSnapshot> {
  let cached: { at: number; value: PowerSnapshot } | null = null
  return async () => {
    if (cached && now() - cached.at < 30_000) return cached.value
    const thermalPressure = knownThermal(monitor.getCurrentThermalState?.())
    let value: PowerSnapshot
    if (platform === 'darwin') {
      const env = childEnv()
      const batt = parsePmsetBatt(await exec(PMSET, ['-g', 'batt'], env))
      const lowPowerMode = parsePmsetLowPower(await exec(PMSET, ['-g'], env))
      value = { onBattery: batt.onBattery, batteryPercent: batt.percent, lowPowerMode, thermalPressure }
    } else {
      const onBattery = monitor.isOnBatteryPower?.() ?? false
      let batteryPercent: number | undefined
      if (onBattery && platform === 'win32') {
        const env = childEnv()
        const out = await exec(WINDOWS_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', WIN_CHARGE_QUERY], env)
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
