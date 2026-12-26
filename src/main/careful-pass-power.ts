/**
 * Power state for the careful pass (battery, low-power mode, thermal pressure), read without a native module in the
 * main process.
 *
 *  - macOS: `/usr/bin/pmset -g batt` (source and charge), `/usr/bin/pmset -g` (low power), Electron thermal state;
 *  - Windows: Electron's battery flag, and the charge from `metis-win-helper battery` or, when that has no answer, a
 *    one-line CIM query (battery saver is not read, so it is left unknown and the battery rule still applies);
 *  - Linux: Electron's battery flag and `/sys/class/power_supply/BAT*`/capacity.
 * An unreadable charge on battery is reported as unknown, which the runner treats as "not enough" (it waits for AC
 * power). Pure parsers are exported for tests; the reader caches for 30 seconds so a pass polls cheaply between
 * windows. macOS uses `/usr/bin/pmset`; Windows uses Métis's own program by its full path and the System32 powershell
 * pin. All get `childEnv()`, so a planted binary cannot read provider keys from the parent environment.
 */
import { readFile, readdir } from 'node:fs/promises'
import type { PowerSnapshot } from './careful-pass-runner'
import { childEnv } from './child-env'
import { readToolOutput } from './infra/process/tool-output'
import { refuseWinHelper, winHelperSpec } from './infra/process/win-helper'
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

/** The charge from Métis's own program, or undefined when there is none or it gave no percent: PowerShell is then
 *  asked, as before. */
async function programCharge(exec: PowerProbe, env: NodeJS.ProcessEnv): Promise<number | undefined> {
  const program = winHelperSpec('battery')
  if (!program) return undefined
  const text = (await exec(program.command, program.args, env)).trim()
  if (/^(100|\d{1,2})$/.test(text)) return Number(text)
  refuseWinHelper('battery', 'no charge in the answer')
  return undefined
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
        batteryPercent = await programCharge(exec, env)
        if (batteryPercent === undefined) {
          const args = ['-NoProfile', '-NonInteractive', '-Command', WIN_CHARGE_QUERY]
          const n = Number.parseInt((await exec(WINDOWS_POWERSHELL, args, env)).trim(), 10)
          if (Number.isFinite(n)) batteryPercent = Math.max(0, Math.min(100, n))
        }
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
