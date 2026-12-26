/**
 * Local device identity for the Métis member pass.
 * Hardware serial when the OS can supply one; otherwise a stable install id.
 * Never invent a serial. Never send a raw serial off-device in this change.
 */
import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { DEVICE_HASH_PREFIX, type SerialKind } from '@shared/license-types'
import { WINDOWS_POWERSHELL } from '../win-security'

const PLACEHOLDER = new Set([
  '',
  'none',
  'null',
  'undefined',
  'to be filled by o.e.m.',
  'to be filled by oem',
  'default string',
  'system serial number',
  'not specified',
  'not available',
  'not applicable',
  'unknown',
  '0'
])

export interface DeviceIdentity {
  platform: NodeJS.Platform
  serialKind: SerialKind
  /** Raw hardware serial or, when unavailable, the install id. Local only. */
  stableId: string
  model: string
  deviceName: string
}

function clean(raw: string | undefined | null): string {
  return (raw ?? '').replace(/[\r\n\0]/g, '').trim()
}

export function isUsableSerial(raw: string | undefined | null): boolean {
  const s = clean(raw)
  if (!s) return false
  return !PLACEHOLDER.has(s.toLowerCase())
}

function readTextFile(path: string): string {
  try {
    if (!existsSync(path)) return ''
    return clean(readFileSync(path, 'utf8'))
  } catch {
    return ''
  }
}

/** One limit for the blocking and the non-blocking read: with two, a PC that answers in between would get its serial
 *  from one and the fallback from the other, and a licence bound to the first would not match the second. */
const READ_TIMEOUT_MS = 2000

function execText(cmd: string, args: string[]): string {
  try {
    return clean(
      execFileSync(cmd, args, {
        encoding: 'utf8',
        timeout: READ_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      })
    )
  } catch {
    return ''
  }
}

function macSerial(): string {
  const ioreg = execText('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
  const m = ioreg.match(/"IOPlatformSerialNumber"\s*=\s*"([^"]+)"/)
  return m?.[1] ? clean(m[1]) : ''
}

function macModel(): string {
  return execText('sysctl', ['-n', 'hw.model'])
}

/** Windows identity facts come from PowerShell, always the pinned System32 binary (see win-security.ts):
 *  Windows' CreateProcess search order includes the current working directory, so a bare 'powershell.exe'
 *  could execute an attacker-planted binary if Métis is ever launched from an attacker-writable cwd. */
const powerShellArgs = (command: string): string[] => ['-NoProfile', '-NonInteractive', '-Command', command]

function runPowerShell(command: string): string {
  return execText(WINDOWS_POWERSHELL, powerShellArgs(command))
}

const WIN_BIOS_SERIAL = '(Get-CimInstance -ClassName Win32_BIOS).SerialNumber'
const WIN_MACHINE_GUID = '(Get-ItemProperty -Path HKLM:\\SOFTWARE\\Microsoft\\Cryptography).MachineGuid'
const WIN_MODEL = '(Get-CimInstance -ClassName Win32_ComputerSystem).Model'

function winSerial(): string {
  const bios = runPowerShell(WIN_BIOS_SERIAL)
  if (isUsableSerial(bios)) return bios
  return runPowerShell(WIN_MACHINE_GUID)
}

function winModel(): string {
  return runPowerShell(WIN_MODEL)
}

function linuxSerial(): string {
  const dmi = readTextFile('/sys/class/dmi/id/product_serial')
  if (isUsableSerial(dmi)) return dmi
  return ''
}

function linuxModel(): string {
  return readTextFile('/sys/class/dmi/id/product_name') || readTextFile('/sys/class/dmi/id/board_name')
}

/** Hardware serial and model cannot change while the process lives, and each read spawns PowerShell (Windows) or
 *  ioreg/sysctl (macOS) synchronously on the main thread, so the facts are read once per platform (FR-012). */
const hardwareIdentityCache = new Map<NodeJS.Platform, { serial: string; model: string }>()

/** Test-only: forget the memoized hardware facts so a test can supply fresh mocks. */
export function __resetHardwareIdentityCacheForTests(): void {
  hardwareIdentityCache.clear()
  loading = null
  failedLoad = null
}

function runPowerShellAsync(command: string): Promise<string> {
  return new Promise((resolve) => {
    try {
      const child = execFile(
        WINDOWS_POWERSHELL,
        powerShellArgs(command),
        { encoding: 'utf8', timeout: READ_TIMEOUT_MS, windowsHide: true },
        (error, stdout) => resolve(error ? '' : clean(stdout))
      )
      child.stdin?.end() // powershell.exe can wait on an open input pipe
    } catch {
      resolve('')
    }
  })
}

let loading: Promise<void> | null = null
let failedLoad: { at: number; identity: { serial: string; model: string } } | null = null

/** Fills the memo on Windows without blocking, with the commands and fallbacks of the blocking read. A caller
 *  that awaits this first gets its values from the memo. */
export function loadHardwareIdentity(platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== 'win32' || hardwareIdentityCache.has(platform)) return Promise.resolve()
  loading ??= (async () => {
    const bios = await runPowerShellAsync(WIN_BIOS_SERIAL)
    const serial = isUsableSerial(bios) ? bios : await runPowerShellAsync(WIN_MACHINE_GUID)
    const model = await runPowerShellAsync(WIN_MODEL)
    // A blocking caller may have been faster: its answer stays, so the identity never changes within a run.
    if (hardwareIdentityCache.has(platform)) return
    if (isUsableSerial(serial)) hardwareIdentityCache.set(platform, { serial, model })
    else failedLoad = { at: Date.now(), identity: { serial, model } }
  })().finally(() => {
    loading = null
  })
  return loading
}

export function readHardwareIdentity(platform: NodeJS.Platform = process.platform): {
  serial: string
  model: string
} {
  const cached = hardwareIdentityCache.get(platform)
  if (cached) return { ...cached }
  // A caller that has just awaited a failed non-blocking read gets that answer, not a second, blocking try.
  if (platform === 'win32' && failedLoad && Date.now() - failedLoad.at < 5000) return { ...failedLoad.identity }
  const identity = readHardwareIdentityUncached(platform)
  // Only a usable serial is final. A failed or timed-out read (busy boot on a weak laptop) is retried on the next
  // call, as before, so one slow spawn cannot pin the install-id fallback for the whole session.
  if (isUsableSerial(identity.serial)) hardwareIdentityCache.set(platform, identity)
  return { ...identity }
}

function readHardwareIdentityUncached(platform: NodeJS.Platform): { serial: string; model: string } {
  try {
    if (platform === 'darwin') return { serial: macSerial(), model: macModel() }
    if (platform === 'win32') return { serial: winSerial(), model: winModel() }
    return { serial: linuxSerial(), model: linuxModel() }
  } catch {
    return { serial: '', model: '' }
  }
}

export function defaultDeviceName(platform: NodeJS.Platform = process.platform): string {
  try {
    const host = clean(hostname())
    if (host) return host
  } catch {
    /* fall through */
  }
  if (platform === 'darwin') return 'This Mac'
  if (platform === 'win32') return 'This PC'
  return 'This device'
}

export function resolveDeviceIdentity(installId: string, platform: NodeJS.Platform = process.platform): DeviceIdentity {
  const hw = readHardwareIdentity(platform)
  const hardware = isUsableSerial(hw.serial)
  const host = defaultDeviceName(platform)
  return {
    platform,
    serialKind: hardware ? 'hardware' : 'install',
    stableId: hardware ? clean(hw.serial) : installId,
    model: hw.model,
    // Hostname first (what the person named the machine). Model is the subtitle path.
    deviceName: host
  }
}

/** SHA-256 hex. Stable for the same (id, platform). Never the raw serial. */
export function hashDeviceId(stableId: string, platform: NodeJS.Platform | string = process.platform): string {
  return createHash('sha256').update(`${DEVICE_HASH_PREFIX}\0${stableId}\0${platform}`, 'utf8').digest('hex')
}

export function formatSerialDisplay(raw: string, kind: SerialKind): string {
  const compact = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  if (!compact) return 'pending'
  // UUID-length or install-id fallback: last four only.
  if (kind === 'install' || compact.length >= 28) {
    return `···${compact.slice(-4)}`
  }
  const groups: string[] = []
  for (let i = 0; i < compact.length; i += 4) groups.push(compact.slice(i, i + 4))
  return groups.join(' · ')
}
