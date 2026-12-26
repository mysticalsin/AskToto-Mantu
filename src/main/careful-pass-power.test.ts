import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

// On GitHub's Windows machine the program is really there: every test here has none unless it says otherwise.
const winHelperMock = vi.hoisted(() => ({ winHelperSpec: vi.fn(), refuseWinHelper: vi.fn() }))
vi.mock('./infra/process/win-helper', () => winHelperMock)
import { childEnv } from './child-env'
import { createPowerReader, parsePmsetBatt, parsePmsetLowPower } from './careful-pass-power'
import { WINDOWS_POWERSHELL } from './win-security'

describe('careful pass power state', () => {
  it('parses pmset battery output', () => {
    const discharging = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t57%; discharging; 3:10 remaining"
    expect(parsePmsetBatt(discharging)).toEqual({ onBattery: true, percent: 57 })
    const charged = "Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged"
    expect(parsePmsetBatt(charged)).toEqual({ onBattery: false, percent: 100 })
    expect(parsePmsetBatt("Now drawing from 'AC Power'")).toEqual({ onBattery: false })
  })

  it('reads low power mode', () => {
    expect(parsePmsetLowPower(' lowpowermode         1\n sleep 1')).toBe(true)
    expect(parsePmsetLowPower(' lowpowermode         0')).toBe(false)
    expect(parsePmsetLowPower('')).toBe(false)
  })

  it('on macOS combines battery, low power mode and thermal state, cached for 30 seconds', async () => {
    let t = 0
    const exec = vi.fn(async (_file: string, args: string[]) =>
      args.includes('batt') ? "Now drawing from 'Battery Power'\n 41%; discharging" : ' lowpowermode 1'
    )
    const read = createPowerReader('darwin', { getCurrentThermalState: () => 'serious' }, () => t, exec)
    expect(await read()).toEqual({
      onBattery: true,
      batteryPercent: 41,
      lowPowerMode: true,
      thermalPressure: 'serious'
    })
    await read()
    expect(exec).toHaveBeenCalledTimes(2)
    t = 31_000
    await read()
    expect(exec).toHaveBeenCalledTimes(4)
  })

  it('on Windows reads the charge only on battery, and leaves it unknown when the query fails', async () => {
    const ok = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async () => '63\r\n'
    )
    expect(await ok()).toMatchObject({ onBattery: true, batteryPercent: 63 })
    const fail = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async () => ''
    )
    expect((await fail()).batteryPercent).toBeUndefined()
    const ac = createPowerReader(
      'win32',
      { isOnBatteryPower: () => false },
      () => 0,
      async () => '5'
    )
    expect(await ac()).toEqual({ onBattery: false, batteryPercent: undefined, thermalPressure: undefined })
  })

  it('asks Windows for the charge through the shared System32 powershell pin, never a bare name', async () => {
    const src = readModuleSource(__dirname, './careful-pass-power').text
    expect(src).toContain('WINDOWS_POWERSHELL')
    expect(src).not.toContain('system32Path(')
    expect(src).not.toMatch(/exec\(\s*['"]powershell\.exe['"]/)
    const commands: Array<{ file: string; env?: NodeJS.ProcessEnv }> = []
    const read = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, _args, env) => {
        commands.push({ file, env })
        return '40\r\n'
      }
    )
    expect(await read()).toMatchObject({ onBattery: true, batteryPercent: 40 })
    expect(commands.map((call) => call.file)).toEqual([WINDOWS_POWERSHELL])
    expect(WINDOWS_POWERSHELL).not.toBe('powershell.exe')
    expect(commands[0].env).toEqual(childEnv())
  })
})

// The probe used to exec a bare `pmset` / `powershell.exe` and inherit process.env. These tests inject the
// spawn and never start a shell. A planted binary in the working directory or ahead of /usr/bin must not run,
// and the child must not receive the operator ingest secret or a provider key.
const POWERSHELL_PIN = /^[A-Za-z]:[\\/](.+[\\/])?System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i

const WIN_CHARGE_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  '(Get-CimInstance Win32_Battery | Select-Object -First 1 -ExpandProperty EstimatedChargeRemaining)'
]

const FIXTURE_INGEST = 'fixture-ingest-secret'
const FIXTURE_OPENAI = 'fixture-openai-key'
const FIXTURE_ANTHROPIC = 'fixture-anthropic-key'
const FIXTURE_GEMINI = 'fixture-gemini-key'
const FIXTURE_ELEVEN = 'fixture-eleven-key'
const FIXTURE_TOKEN = 'fixture-hf-token'
const FIXTURE_VALUES = [
  FIXTURE_INGEST,
  FIXTURE_OPENAI,
  FIXTURE_ANTHROPIC,
  FIXTURE_GEMINI,
  FIXTURE_ELEVEN,
  FIXTURE_TOKEN
]

interface ProbeCall {
  file: string
  args: string[]
  env?: NodeJS.ProcessEnv
}

function stubParentSecrets(): void {
  vi.stubEnv('PATH', '/usr/bin:/bin')
  vi.stubEnv('HOME', '/home/fixture')
  vi.stubEnv('METIS_OPERATOR_INGEST_SECRET', FIXTURE_INGEST)
  vi.stubEnv('OPENAI_API_KEY', FIXTURE_OPENAI)
  vi.stubEnv('openai_api_key', FIXTURE_OPENAI)
  vi.stubEnv('ANTHROPIC_API_KEY', FIXTURE_ANTHROPIC)
  vi.stubEnv('GEMINI_API_KEY', FIXTURE_GEMINI)
  vi.stubEnv('ELEVENLABS_API_KEY', FIXTURE_ELEVEN)
  vi.stubEnv('HF_TOKEN', FIXTURE_TOKEN)
  vi.stubEnv('ASKTOTO_KEEP_ME', 'keep-me')
}

function expectCleanProbeEnv(env: NodeJS.ProcessEnv | undefined): void {
  expect(env).toBeTruthy()
  const child = env as NodeJS.ProcessEnv
  expect(child).not.toBe(process.env)
  expect(child.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
  expect(child.OPENAI_API_KEY).toBeUndefined()
  expect(child.openai_api_key).toBeUndefined()
  expect(child.ANTHROPIC_API_KEY).toBeUndefined()
  expect(child.GEMINI_API_KEY).toBeUndefined()
  expect(child.ELEVENLABS_API_KEY).toBeUndefined()
  expect(child.HF_TOKEN).toBeUndefined()
  expect(child.ASKTOTO_KEEP_ME).toBeUndefined()
  for (const value of Object.values(child)) {
    for (const secret of FIXTURE_VALUES) expect(value).not.toBe(secret)
  }
  expect(child).toEqual(childEnv())
}

async function recordProbe(calls: ProbeCall[], file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  calls.push({ file, args: [...args], env })
  if (args.includes('batt')) return "Now drawing from 'Battery Power'\n 41%; discharging"
  if (args[0] === '-NoProfile') return '63\r\n'
  return ' lowpowermode 1'
}

function expectPowershellPin(file: string): void {
  expect(file).not.toBe('powershell.exe')
  expect(file.replaceAll('\\', '/').endsWith('WindowsPowerShell/v1.0/powershell.exe')).toBe(true)
  expect(file).toMatch(POWERSHELL_PIN)
}

describe('careful pass power probe launch', () => {
  beforeEach(() => {
    stubParentSecrets()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('on darwin runs /usr/bin/pmset and passes a child env with no secret or provider key', async () => {
    const calls: ProbeCall[] = []
    let t = 0
    const read = createPowerReader(
      'darwin',
      { getCurrentThermalState: () => 'nominal' },
      () => t,
      (file, args, env) => recordProbe(calls, file, args, env)
    )
    expect(await read()).toEqual({
      onBattery: true,
      batteryPercent: 41,
      lowPowerMode: true,
      thermalPressure: 'nominal'
    })
    expect(calls.map((call) => call.file)).toEqual(['/usr/bin/pmset', '/usr/bin/pmset'])
    expect(calls[0].args).toEqual(['-g', 'batt'])
    expect(calls[1].args).toEqual(['-g'])
    expectCleanProbeEnv(calls[0].env)
    expectCleanProbeEnv(calls[1].env)
    t = 31_000
    await read()
    expect(calls).toHaveLength(4)
    for (const call of calls) {
      expect(call.file).toBe('/usr/bin/pmset')
      expectCleanProbeEnv(call.env)
    }
  })

  it('on win32 runs the System32 powershell pin and passes a child env with no secret or provider key', async () => {
    const calls: ProbeCall[] = []
    const read = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      (file, args, env) => recordProbe(calls, file, args, env)
    )
    expect(await read()).toMatchObject({ onBattery: true, batteryPercent: 63 })
    expect(calls).toHaveLength(1)
    expectPowershellPin(calls[0].file)
    expect(calls[0].args).toEqual(WIN_CHARGE_ARGS)
    expectCleanProbeEnv(calls[0].env)
  })

  it('on win32 still pins powershell when the charge text is empty or above 100', async () => {
    const emptyCalls: ProbeCall[] = []
    const empty = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, args, env) => {
        emptyCalls.push({ file, args: [...args], env })
        return ''
      }
    )
    expect((await empty()).batteryPercent).toBeUndefined()
    expectPowershellPin(emptyCalls[0].file)
    expectCleanProbeEnv(emptyCalls[0].env)

    const highCalls: ProbeCall[] = []
    const high = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, args, env) => {
        highCalls.push({ file, args: [...args], env })
        return '150\r\n'
      }
    )
    expect((await high()).batteryPercent).toBe(100)
    expectPowershellPin(highCalls[0].file)
    expect(highCalls[0].args).toEqual(WIN_CHARGE_ARGS)
    expectCleanProbeEnv(highCalls[0].env)
  })

  it('drops an unknown thermal state and still pins /usr/bin/pmset', async () => {
    const calls: ProbeCall[] = []
    const read = createPowerReader(
      'darwin',
      { getCurrentThermalState: () => 'melting' },
      () => 0,
      (file, args, env) => recordProbe(calls, file, args, env)
    )
    const snapshot = await read()
    expect(snapshot.thermalPressure).toBeUndefined()
    expect(snapshot.lowPowerMode).toBe(true)
    expect(calls.map((call) => call.file)).toEqual(['/usr/bin/pmset', '/usr/bin/pmset'])
    expectCleanProbeEnv(calls[0].env)
  })

  it('on win32 clamps 0 and a negative charge, and ignores a non-numeric reply', async () => {
    const zeroCalls: ProbeCall[] = []
    const zero = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, args, env) => {
        zeroCalls.push({ file, args: [...args], env })
        return '0\r\n'
      }
    )
    expect((await zero()).batteryPercent).toBe(0)
    expectPowershellPin(zeroCalls[0].file)
    expectCleanProbeEnv(zeroCalls[0].env)

    const lowCalls: ProbeCall[] = []
    const low = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, args, env) => {
        lowCalls.push({ file, args: [...args], env })
        return '-5'
      }
    )
    expect((await low()).batteryPercent).toBe(0)
    expectPowershellPin(lowCalls[0].file)
    expect(lowCalls[0].args).toEqual(WIN_CHARGE_ARGS)

    const textCalls: ProbeCall[] = []
    const text = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, args, env) => {
        textCalls.push({ file, args: [...args], env })
        return 'nope'
      }
    )
    expect((await text()).batteryPercent).toBeUndefined()
    expectPowershellPin(textCalls[0].file)
    expectCleanProbeEnv(textCalls[0].env)
  })

  it('concurrent darwin reads each use /usr/bin/pmset and a clean child env', async () => {
    const calls: ProbeCall[] = []
    const read = createPowerReader(
      'darwin',
      { getCurrentThermalState: () => 'fair' },
      () => 0,
      (file, args, env) => recordProbe(calls, file, args, env)
    )
    await Promise.all([read(), read()])
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const call of calls) {
      expect(call.file).toBe('/usr/bin/pmset')
      expect(call.args[0]).toBe('-g')
      expectCleanProbeEnv(call.env)
    }
  })

  it('on darwin still runs /usr/bin/pmset when pmset output is empty or not a power line', async () => {
    const calls: ProbeCall[] = []
    const read = createPowerReader(
      'darwin',
      { getCurrentThermalState: () => 'critical' },
      () => 0,
      async (file, args, env) => {
        calls.push({ file, args: [...args], env })
        return args.includes('batt') ? '' : 'not a power mode line'
      }
    )
    expect(await read()).toEqual({
      onBattery: false,
      batteryPercent: undefined,
      lowPowerMode: false,
      thermalPressure: 'critical'
    })
    expect(calls.map((call) => call.file)).toEqual(['/usr/bin/pmset', '/usr/bin/pmset'])
    expect(calls[0].args).toEqual(['-g', 'batt'])
    expect(calls[1].args).toEqual(['-g'])
    expectCleanProbeEnv(calls[0].env)
    expectCleanProbeEnv(calls[1].env)
  })

  it('on darwin probes /usr/bin/pmset on AC power with low power off', async () => {
    const calls: ProbeCall[] = []
    const read = createPowerReader(
      'darwin',
      { getCurrentThermalState: () => 'nominal' },
      () => 0,
      async (file, args, env) => {
        calls.push({ file, args: [...args], env })
        if (args.includes('batt')) return "Now drawing from 'AC Power'\n -InternalBattery-0\t80%; charging"
        return ' lowpowermode 0'
      }
    )
    expect(await read()).toEqual({
      onBattery: false,
      batteryPercent: 80,
      lowPowerMode: false,
      thermalPressure: 'nominal'
    })
    expect(calls.map((call) => call.file)).toEqual(['/usr/bin/pmset', '/usr/bin/pmset'])
    expectCleanProbeEnv(calls[0].env)
    expectCleanProbeEnv(calls[1].env)
  })

  it('on darwin pins /usr/bin/pmset when the monitor has no thermal method', async () => {
    const calls: ProbeCall[] = []
    const read = createPowerReader(
      'darwin',
      {},
      () => 0,
      (file, args, env) => recordProbe(calls, file, args, env)
    )
    const snapshot = await read()
    expect(snapshot.thermalPressure).toBeUndefined()
    expect(snapshot.onBattery).toBe(true)
    expect(calls.map((call) => call.file)).toEqual(['/usr/bin/pmset', '/usr/bin/pmset'])
    expectCleanProbeEnv(calls[0].env)
    expectCleanProbeEnv(calls[1].env)
  })

  it('on win32 treats a whitespace-only charge as unknown and still pins powershell', async () => {
    const calls: ProbeCall[] = []
    const read = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, args, env) => {
        calls.push({ file, args: [...args], env })
        return ' \r\n\t'
      }
    )
    expect((await read()).batteryPercent).toBeUndefined()
    expect((await read()).onBattery).toBe(true)
    expectPowershellPin(calls[0].file)
    expect(calls[0].args).toEqual(WIN_CHARGE_ARGS)
    expectCleanProbeEnv(calls[0].env)
    expect(calls).toHaveLength(1)
  })
})

describe('careful pass battery charge from the program', () => {
  const PROGRAM = { command: 'metis-win-helper.exe', args: ['battery'] }

  beforeEach(() => {
    winHelperMock.winHelperSpec.mockReset().mockReturnValue(PROGRAM)
    winHelperMock.refuseWinHelper.mockReset()
  })

  afterEach(() => {
    winHelperMock.winHelperSpec.mockReset()
  })

  const read = async (programAnswer: string) => {
    const files: string[] = []
    const reader = createPowerReader(
      'win32',
      { isOnBatteryPower: () => true },
      () => 0,
      async (file, _args, env) => {
        files.push(file)
        expect(env).toEqual(childEnv())
        return file === PROGRAM.command ? programAnswer : '40\r\n'
      }
    )
    return { snapshot: await reader(), files }
  }

  it('takes the charge from the program and does not start PowerShell', async () => {
    const { snapshot, files } = await read('63\n')
    expect(snapshot.batteryPercent).toBe(63)
    expect(files).toEqual([PROGRAM.command])
    expect(winHelperMock.refuseWinHelper).not.toHaveBeenCalled()
  })

  it.each(['', 'thread panicked', '150'])('asks PowerShell when the program answers %j', async (answer) => {
    const { snapshot, files } = await read(answer)
    expect(snapshot.batteryPercent).toBe(40)
    expect(files).toEqual([PROGRAM.command, WINDOWS_POWERSHELL])
    expect(winHelperMock.refuseWinHelper).toHaveBeenCalledWith('battery', expect.any(String))
  })
})
