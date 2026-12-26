import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileMock = vi.hoisted(() => vi.fn())

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, execFile: execFileMock }
})

// On GitHub's Windows machine the program is really there: these tests are about the PowerShell launch.
vi.mock('./infra/process/win-helper', () => ({ winHelperSpec: () => null, refuseWinHelper: vi.fn() }))

import { childEnv } from './child-env'
import { createPowerReader } from './careful-pass-power'
import { WINDOWS_POWERSHELL } from './win-security'

interface ExecOptions {
  timeout?: number
  windowsHide?: boolean
  shell?: boolean
  env?: NodeJS.ProcessEnv
}

const FIXTURE_INGEST = 'fixture-ingest-secret'
const FIXTURE_OPENAI = 'fixture-openai-key'
const FIXTURE_GEMINI = 'fixture-gemini-key'
const FIXTURE_TOKEN = 'fixture-hf-token'
const FIXTURE_VALUES = [FIXTURE_INGEST, FIXTURE_OPENAI, FIXTURE_GEMINI, FIXTURE_TOKEN, 'fixture-anthropic-key']

function stubParentSecrets(): void {
  vi.stubEnv('PATH', '/usr/bin:/bin')
  vi.stubEnv('HOME', '/home/fixture')
  vi.stubEnv('METIS_OPERATOR_INGEST_SECRET', FIXTURE_INGEST)
  vi.stubEnv('OPENAI_API_KEY', FIXTURE_OPENAI)
  vi.stubEnv('openai_api_key', FIXTURE_OPENAI)
  vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-anthropic-key')
  vi.stubEnv('GEMINI_API_KEY', FIXTURE_GEMINI)
  vi.stubEnv('HF_TOKEN', FIXTURE_TOKEN)
  vi.stubEnv('ASKTOTO_KEEP_ME', 'keep-me')
}

function expectNoFixtureSecret(env: NodeJS.ProcessEnv | undefined): void {
  expect(env).toBeTruthy()
  expect(env).not.toBe(process.env)
  expect(env?.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
  expect(env?.OPENAI_API_KEY).toBeUndefined()
  expect(env?.openai_api_key).toBeUndefined()
  expect(env?.GEMINI_API_KEY).toBeUndefined()
  expect(env?.HF_TOKEN).toBeUndefined()
  expect(env?.ASKTOTO_KEEP_ME).toBeUndefined()
  for (const value of Object.values(env ?? {})) {
    for (const secret of FIXTURE_VALUES) expect(value).not.toBe(secret)
  }
}

type ExecCallback = (err: Error | null, stdout?: string) => void

function answer(args: readonly string[]): string {
  if (args.includes('batt')) return "Now drawing from 'Battery Power'\n 41%; discharging"
  if (args.includes('-Command')) return '63\r\n'
  return ' lowpowermode 1'
}

describe('careful pass power probe default exec', () => {
  beforeEach(() => {
    execFileMock.mockReset()
    execFileMock.mockImplementation(
      (_file: string, args: readonly string[], _options: ExecOptions, cb: ExecCallback) => {
        cb(null, answer(args))
      }
    )
    stubParentSecrets()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('spawns /usr/bin/pmset with childEnv and no shell', async () => {
    const read = createPowerReader('darwin', { getCurrentThermalState: () => 'serious' })
    expect(await read()).toEqual({
      onBattery: true,
      batteryPercent: 41,
      lowPowerMode: true,
      thermalPressure: 'serious'
    })
    expect(execFileMock).toHaveBeenCalledTimes(2)
    for (const call of execFileMock.mock.calls) {
      const [file, args, options] = call as [string, string[], ExecOptions]
      expect(file).toBe('/usr/bin/pmset')
      expect(args[0]).toBe('-g')
      expect(options.shell).toBe(false)
      expect(options.windowsHide).toBe(true)
      expect(options.timeout).toBe(5_000)
      expect(options.env).toEqual(childEnv())
      expectNoFixtureSecret(options.env)
    }
    expect(execFileMock.mock.calls[0][1]).toEqual(['-g', 'batt'])
    expect(execFileMock.mock.calls[1][1]).toEqual(['-g'])
  })

  it('spawns the System32 powershell pin with childEnv and the constant charge query', async () => {
    const read = createPowerReader('win32', { isOnBatteryPower: () => true })
    expect(await read()).toMatchObject({ onBattery: true, batteryPercent: 63 })
    expect(execFileMock).toHaveBeenCalledTimes(1)
    const [file, args, options] = execFileMock.mock.calls[0] as [string, string[], ExecOptions]
    expect(file).toBe(WINDOWS_POWERSHELL)
    expect(file).not.toBe('powershell.exe')
    expect(file.replaceAll('\\', '/').endsWith('WindowsPowerShell/v1.0/powershell.exe')).toBe(true)
    expect(args).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance Win32_Battery | Select-Object -First 1 -ExpandProperty EstimatedChargeRemaining)'
    ])
    expect(options.shell).toBe(false)
    expect(options.windowsHide).toBe(true)
    expect(options.timeout).toBe(5_000)
    expect(typeof options.timeout).toBe('number')
    expect(options.env).toEqual(childEnv())
    expectNoFixtureSecret(options.env)
  })

  it('a failed Windows spawn still used the System32 pin, shell false, and a clean env', async () => {
    execFileMock.mockImplementation(
      (_file: string, _args: readonly string[], _options: ExecOptions, cb: ExecCallback) => {
        cb(new Error(FIXTURE_INGEST))
      }
    )
    const read = createPowerReader('win32', { isOnBatteryPower: () => true })
    const snapshot = await read()
    expect(snapshot.batteryPercent).toBeUndefined()
    expect(snapshot.onBattery).toBe(true)
    expect(JSON.stringify(snapshot)).not.toContain(FIXTURE_INGEST)
    const [file, args, options] = execFileMock.mock.calls[0] as [string, string[], ExecOptions]
    expect(file).toBe(WINDOWS_POWERSHELL)
    expect(file).not.toBe('powershell.exe')
    expect(file.replaceAll('\\', '/').endsWith('WindowsPowerShell/v1.0/powershell.exe')).toBe(true)
    expect(args[0]).toBe('-NoProfile')
    expect(args).not.toContain(FIXTURE_INGEST)
    expect(options.shell).toBe(false)
    expect(options.timeout).toBe(5_000)
    expect(options.env).toEqual(childEnv())
    expectNoFixtureSecret(options.env)
  })

  it('a failed macOS spawn still used /usr/bin/pmset and did not return the parent secret', async () => {
    execFileMock.mockImplementation(
      (_file: string, _args: readonly string[], _options: ExecOptions, cb: ExecCallback) => {
        cb(new Error(FIXTURE_OPENAI))
      }
    )
    const read = createPowerReader('darwin', { getCurrentThermalState: () => 'fair' })
    const snapshot = await read()
    expect(snapshot).toEqual({
      onBattery: false,
      batteryPercent: undefined,
      lowPowerMode: false,
      thermalPressure: 'fair'
    })
    expect(JSON.stringify(snapshot)).not.toContain(FIXTURE_OPENAI)
    expect(execFileMock).toHaveBeenCalledTimes(2)
    for (const call of execFileMock.mock.calls) {
      const [file, args, options] = call as [string, string[], ExecOptions]
      expect(file).toBe('/usr/bin/pmset')
      expect(args[0]).toBe('-g')
      expect(options.shell).toBe(false)
      expect(options.timeout).toBe(5_000)
      expectNoFixtureSecret(options.env)
    }
  })

  it('does not spawn on linux or on Windows while on AC power', async () => {
    const linux = createPowerReader('linux', { isOnBatteryPower: () => true })
    await linux()
    const ac = createPowerReader('win32', { isOnBatteryPower: () => false })
    expect(await ac()).toEqual({ onBattery: false, batteryPercent: undefined, thermalPressure: undefined })
    expect(execFileMock).not.toHaveBeenCalled()
  })
})
