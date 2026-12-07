import { describe, expect, it } from 'vitest'
import { selectMetisTree } from './process-budget.mjs'
import { DARWIN_PS_ARGS, cpuPercentBetween, parsePsCpuSeconds, rowsFromDarwinPs } from './sample-metis.mjs'
import * as sampler from './sample-metis.mjs'

type WinRow = { pid: number; ppid: number; cpuPercent: number; rssBytes: number; command: string }

function windowsRows(stdout: string): WinRow[] {
  const parse = sampler.rowsFromWindowsProcessTable as ((text: string) => WinRow[]) | undefined
  if (typeof parse !== 'function') return []
  return parse(stdout)
}

function powershellFile(env: NodeJS.ProcessEnv): string {
  const pathFor = sampler.windowsPowerShellPath as ((value: NodeJS.ProcessEnv) => string) | undefined
  if (typeof pathFor !== 'function') return 'powershell.exe'
  return pathFor(env)
}

describe('darwin CPU interval', () => {
  it('reads cumulative CPU time, not the decayed pcpu average', () => {
    expect(DARWIN_PS_ARGS.join(' ')).toContain('time=')
    expect(DARWIN_PS_ARGS.join(' ')).not.toContain('pcpu')
    expect(parsePsCpuSeconds('0:00.50')).toBeCloseTo(0.5)
    expect(parsePsCpuSeconds('15:27.86')).toBeCloseTo(15 * 60 + 27.86)
    expect(parsePsCpuSeconds('1:02:03.50')).toBeCloseTo(3_600 + 120 + 3.5)
    expect(cpuPercentBetween(1, 1.5, 1_000)).toBeCloseTo(50)
    expect(cpuPercentBetween(0, 2, 1_000)).toBeCloseTo(200)
    expect(cpuPercentBetween(2, 1, 1_000)).toBe(0)
    expect(cpuPercentBetween(1, 2, 0)).toBe(0)
  })

  it('turns two ps time samples into an interval rate', () => {
    const state = new Map()
    const first = rowsFromDarwinPs('10 1 0:01.00 2048 Metis QA\n', 1_000, state)
    expect(first[0]?.cpuPercent).toBe(0)
    expect(first[0]?.rssBytes).toBe(2048 * 1024)
    const second = rowsFromDarwinPs('10 1 0:01.25 2048 Metis QA\n', 1_500, state)
    expect(second[0]?.cpuPercent).toBeCloseTo(50)
  })

  it('starts again when a pid disappears or its CPU time moves backwards', () => {
    const state = new Map()
    rowsFromDarwinPs('10 1 0:05.00 100 Metis QA\n', 1_000, state)
    rowsFromDarwinPs('11 1 0:00.00 100 other\n', 2_000, state)
    const reused = rowsFromDarwinPs('10 1 0:10.00 100 Metis QA\n', 3_000, state)
    expect(reused[0]?.cpuPercent).toBe(0)
    const dropped = rowsFromDarwinPs('10 1 0:00.10 100 Metis QA\n', 4_000, state)
    expect(dropped[0]?.cpuPercent).toBe(0)
  })
})

describe('windows sampler', () => {
  const pin = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

  it('parses Metis.exe rows and drops malformed Windows table lines', () => {
    const rows = windowsRows(
      '10\t1\t12.5\t1048576\tC:\\qa\\Metis.exe\r\n' +
        '11\t10\t3\t2048\tC:\\qa\\Metis.exe --type=renderer\n' +
        'nope\n' +
        '12\t1\tfast\t10\tC:\\qa\\Metis.exe\n' +
        '13\t1\t1\t1024\tC:\\qa\\Metis.exe\t--type=gpu-process\n'
    )
    expect(rows.map((item) => item.command)).toEqual([
      'C:\\qa\\Metis.exe',
      'C:\\qa\\Metis.exe --type=renderer',
      'C:\\qa\\Metis.exe\t--type=gpu-process'
    ])
    expect(rows[0]).toEqual({ pid: 10, ppid: 1, cpuPercent: 12.5, rssBytes: 1048576, command: 'C:\\qa\\Metis.exe' })
    expect(windowsRows('12\t1\t12,5\t1024\tC:\\qa\\Metis.exe\n')).toEqual([])
    expect(windowsRows('no\t1\t1\t1\tC:\\qa\\Metis.exe\n')).toEqual([])
    expect(windowsRows('10.5\t1\t1\t1\tC:\\qa\\Metis.exe\n')).toEqual([])
    expect(windowsRows('9\t1\t1\t-5\tC:\\qa\\Metis.exe\n')).toEqual([
      { pid: 9, ppid: 1, cpuPercent: 1, rssBytes: -5, command: 'C:\\qa\\Metis.exe' }
    ])
    expect(windowsRows('')).toEqual([])
    expect(sampler.rowsFromWindowsProcessTable?.(null as unknown as string) ?? []).toEqual([])
  })

  it('uses System32 powershell.exe, not a bare name', () => {
    expect(powershellFile({ SystemRoot: 'C:\\Windows' })).toBe(pin)
    expect(powershellFile({ SystemRoot: 'C:\\Windows' })).not.toBe('powershell.exe')
    expect(powershellFile({ SystemRoot: 'D:\\Windows' })).toBe(
      'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    )
    expect(powershellFile({ windir: 'E:\\Windows' })).toBe(
      'E:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    )
    expect(powershellFile({ SystemRoot: 'C:\\Windows\\..\\evil' })).toBe(pin)
    expect(powershellFile({ SystemRoot: '\\\\server\\share' })).toBe(pin)
    expect(powershellFile({ SystemRoot: 'C:/Windows' })).toBe(pin)
    expect(powershellFile({ SystemRoot: 'c:\\windows' })).toBe(pin)
    expect(powershellFile({ SystemRoot: 'C:\\Windows ' })).toBe(pin)
    expect(powershellFile({ SystemRoot: 'not-a-root', windir: 'D:\\Windows' })).toBe(
      'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    )
    expect(powershellFile(null as unknown as NodeJS.ProcessEnv)).toBe(pin)
    expect(powershellFile({})).toBe(pin)
    const command = sampler.windowsSampleCommand as
      | ((env: NodeJS.ProcessEnv) => { file: string; args: string[] })
      | undefined
    const args = typeof command === 'function' ? command({ SystemRoot: 'C:\\Windows' }).args.join('\n') : ''
    expect(args).toContain('InvariantCulture')
    expect(args).toContain('PSModulePath')
    expect(args).toContain('.Replace')
    expect(args).not.toContain('ASKTOTO_USERDATA')
    expect(args).not.toContain('C:\\qa')
  })

  it('emits a real tab between the five Windows process fields', () => {
    const command = sampler.windowsSampleCommand as
      | ((env: NodeJS.ProcessEnv) => { file: string; args: string[] })
      | undefined
    expect(typeof command).toBe('function')
    if (typeof command !== 'function') throw new Error('windowsSampleCommand missing')
    const args = command({ SystemRoot: 'C:\\Windows' }).args
    const script = args[args.length - 1] ?? ''
    expect(script).toContain('{0}\t{1}\t{2}\t{3}\t{4}')
    expect(script).toContain("'{0}\t{1}\t{2}\t{3}\t{4}'")
    expect(script).not.toContain('`t')
    const encodingAt = script.indexOf('UTF8Encoding($false)')
    const outputAt = script.indexOf('$OutputEncoding = [Console]::OutputEncoding')
    const cimAt = script.indexOf('Get-CimInstance')
    const formatAt = script.indexOf('{0}\t{1}\t{2}\t{3}\t{4}')
    expect(encodingAt).toBeGreaterThan(-1)
    expect(outputAt).toBeGreaterThan(encodingAt)
    expect(encodingAt).toBeLessThan(cimAt)
    expect(formatAt).toBeGreaterThan(cimAt)
    const formatLine = script.split('\n').find((line) => line.includes('-f $id,')) ?? ''
    const quoted = formatLine.match(/'([^']*)'/)?.[1] ?? ''
    expect(quoted).toBe('{0}\t{1}\t{2}\t{3}\t{4}')
    const rendered = quoted
      .replace('{0}', '10')
      .replace('{1}', '1')
      .replace('{2}', '12.5')
      .replace('{3}', '1048576')
      .replace('{4}', 'C:\\qa\\Metis.exe --type=renderer')
    expect(windowsRows(`${rendered}\r\n`)).toEqual([
      {
        pid: 10,
        ppid: 1,
        cpuPercent: 12.5,
        rssBytes: 1048576,
        command: 'C:\\qa\\Metis.exe --type=renderer'
      }
    ])
    expect(windowsRows('10`t1`t4`t4096`tC:\\qa\\Metis.exe\n')).toEqual([])
    const bom = windowsRows('\uFEFF10\t1\t12.5\t1048576\tC:\\qa\\Metis.exe\n')
    expect(bom).toEqual([
      { pid: 10, ppid: 1, cpuPercent: 12.5, rssBytes: 1048576, command: 'C:\\qa\\Metis.exe' }
    ])
  })

  it('selects the launched exe from the table the sampler script prints', () => {
    const command = sampler.windowsSampleCommand as
      | ((env: NodeJS.ProcessEnv) => { file: string; args: string[] })
      | undefined
    if (typeof command !== 'function') throw new Error('windowsSampleCommand missing')
    const args = command({ SystemRoot: 'C:\\Windows' }).args
    const script = args[args.length - 1] ?? ''
    const formatLine = script.split('\n').find((line) => line.includes('-f $id,')) ?? ''
    const quoted = formatLine.match(/'([^']*)'/)?.[1] ?? ''
    const paint = (pid: string, ppid: string, cpu: string, rss: string, cmd: string) =>
      ['{0}', '{1}', '{2}', '{3}', '{4}'].reduce(
        (line, token, index) => line.replace(token, [pid, ppid, cpu, rss, cmd][index] ?? ''),
        quoted
      )
    const qa = 'C:\\qa\\Metis.exe'
    const table = [paint('10', '1', '20', '1048576', qa), paint('11', '10', '5', '2048', `${qa} --type=renderer`)]
    const selected = selectMetisTree(windowsRows(`${table.join('\n')}\n`), { qaExecutable: qa })
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [10, 'main'],
      [11, 'renderer']
    ])
    const ship = 'C:\\Program Files\\Metis\\Metis.exe'
    const refused = selectMetisTree(windowsRows(`${paint('20', '1', '40', '800', ship)}\n`), { qaExecutable: qa })
    expect(refused).toEqual({ ok: false, reason: 'production-identity' })
  })

  it('spawns that System32 powershell and parses the table it returns', async () => {
    const calls: {
      file: string
      args: string[]
      timeout?: number
      windowsHide?: boolean
      encoding?: string
    }[] = []
    const execFile = async (
      file: string,
      args: string[],
      options: { timeout?: number; windowsHide?: boolean; encoding?: string }
    ) => {
      calls.push({
        file,
        args,
        timeout: options.timeout,
        windowsHide: options.windowsHide,
        encoding: options.encoding
      })
      return { stdout: '10\t1\t4\t4096\tC:\\qa\\Metis.exe\n' }
    }
    const rows = await sampler.listWindowsProcesses({ SystemRoot: 'C:\\Windows' }, execFile)
    expect(calls.map((call) => call.file)).toEqual([pin])
    expect(calls[0]?.args[0]).toBe('-NoProfile')
    expect(calls[0]?.args.join('\n')).not.toContain('C:\\qa')
    expect(calls[0]?.timeout).toBe(15_000)
    expect(calls[0]?.windowsHide).toBe(true)
    expect(calls[0]?.encoding).toBe('utf8')
    const spawned = calls[0]
    if (!spawned) throw new Error('powershell was not spawned')
    const script = spawned.args[spawned.args.length - 1] ?? ''
    expect(script).toContain('{0}\t{1}\t{2}\t{3}\t{4}')
    expect(script).toContain('UTF8Encoding($false)')
    expect(rows[0]?.command).toBe('C:\\qa\\Metis.exe')
  })

  it('surfaces a PowerShell timeout instead of treating it as an empty process list', async () => {
    const execFile = async () => {
      throw new Error('ETIMEDOUT')
    }
    const listed = sampler.listWindowsProcesses({ SystemRoot: 'C:\\Windows' }, execFile)
    await expect(listed).rejects.toThrow('ETIMEDOUT')
  })
})
