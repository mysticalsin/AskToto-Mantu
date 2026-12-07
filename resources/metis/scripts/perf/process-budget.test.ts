import { describe, expect, it, vi } from 'vitest'
import { runCheckCli } from './check-budget.mjs'
import {
  BUDGET,
  QA_BUNDLE_ID,
  SAMPLE_INTERVAL_MS,
  checkBudget,
  collectSamples,
  percentile,
  selectMetisTree,
  summarizeSeries,
  topCosts
} from './process-budget.mjs'
import { runSampleCli, sampleProcessEnv } from './sample-metis.mjs'

const MB = 1024 * 1024
const qa = '/Applications/Metis QA.app/Contents/MacOS/Metis QA'
const helper = '/Applications/Metis QA.app/Contents/Helpers/metis-mac-helper'

function row(
  pid: number,
  ppid: number,
  cpu: number,
  rssMb: number,
  command: string
): { pid: number; ppid: number; cpuPercent: number; rssBytes: number; command: string } {
  return { pid, ppid, cpuPercent: cpu, rssBytes: rssMb * MB, command }
}

describe('process budget math', () => {
  it('uses a one second sample and the QA bundle only', () => {
    expect(SAMPLE_INTERVAL_MS).toBe(1_000)
    expect(sampleProcessEnv({ PATH: '/bin', LC_ALL: 'fr_FR.UTF-8' }).LC_ALL).toBe('C')
    expect(sampleProcessEnv({ PATH: '/bin' }).LANG).toBe('C')
    expect(sampleProcessEnv({ PATH: '/bin' }).PATH).toBe('/bin')
    expect(QA_BUNDLE_ID).toBe('com.mantu.asktoto.qa')
    expect(BUDGET.idleCpuAvgMax).toBe(1)
    expect(BUDGET.idleRssAvgMaxBytes).toBe(350 * MB)
    expect(BUDGET.listeningCpuAvgMaxApple).toBe(15)
    expect(BUDGET.listeningCpuAvgMaxWindows).toBe(25)
    expect(BUDGET.listeningRssAvgMaxBytes).toBe(900 * MB)
    expect(BUDGET.leakBytesPerHourMax).toBe(50 * MB)
    expect(BUDGET.dictationFirstTextMaxMs).toBe(700)
    expect(BUDGET.dictationCpuIdleWithinMs).toBe(5_000)
    expect(BUDGET.launchColdMaxMs).toBe(2_000)
    expect(BUDGET.launchFrameP95MaxMs).toBe(20)
  })

  it('takes an inclusive nearest-rank percentile and refuses an empty series', () => {
    expect(percentile([10, 20, 30, 40], 95)).toBe(40)
    expect(percentile([1, 2, 3, 4, 5], 95)).toBe(5)
    expect(percentile([4], 95)).toBe(4)
    expect(percentile([], 95)).toBeNull()
  })
})

describe('selectMetisTree', () => {
  it('keeps the QA process and its helpers, and names each role', () => {
    const selected = selectMetisTree([
      row(10, 1, 0.2, 80, `${qa} --bundle-id=com.mantu.asktoto.qa`),
      row(11, 10, 0.4, 40, `${qa} --type=renderer`),
      row(12, 10, 0.1, 20, `${qa} --type=utility`),
      row(13, 11, 0.3, 15, `${helper} --type=gpu-process`),
      row(14, 1, 9, 500, '/usr/bin/unrelated'),
      { pid: 0, ppid: 1, cpuPercent: 1, rssBytes: 1, command: qa },
      { pid: 15, ppid: 10, cpuPercent: Number.NaN, rssBytes: 1, command: helper },
      { pid: 16, ppid: 10, cpuPercent: 1, rssBytes: -1, command: helper }
    ])
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.processes.map((p) => [p.pid, p.role])).toEqual([
      [10, 'main'],
      [11, 'renderer'],
      [12, 'utility'],
      [13, 'helper']
    ])
  })

  it('refuses a production bundle even when a QA process is also listed', () => {
    const selected = selectMetisTree([
      row(10, 1, 0.1, 10, `${qa} --bundle-id=com.mantu.asktoto.qa`),
      row(20, 1, 4, 400, '/Applications/Metis.app/Contents/MacOS/Metis --bundle-id=com.mantu.asktoto')
    ])
    expect(selected).toEqual({ ok: false, reason: 'production-identity' })
  })

  it('returns no processes when nothing belongs to the QA build', () => {
    const selected = selectMetisTree([row(3, 1, 1, 10, '/bin/zsh')])
    expect(selected).toEqual({ ok: true, processes: [] })
  })
})

describe('summarizeSeries and topCosts', () => {
  const proc = (pid: number, cpu: number, rssMb: number, command: string, role: string) => ({
    pid,
    ppid: 1,
    cpuPercent: cpu,
    rssBytes: rssMb * MB,
    command,
    role
  })

  it('sums every process, then reports average, p95 and hourly growth', () => {
    const summary = summarizeSeries([
      { atMs: 0, processes: [proc(1, 0.2, 100, qa, 'main'), proc(2, 0.2, 50, helper, 'helper')] },
      { atMs: 60 * 60 * 1000, processes: [proc(1, 0.4, 120, qa, 'main'), proc(2, 0.6, 80, helper, 'helper')] }
    ])
    expect(summary.cpu.avg).toBeCloseTo(0.7)
    expect(summary.cpu.p95).toBe(1)
    expect(summary.rssBytes.first).toBe(150 * MB)
    expect(summary.rssBytes.last).toBe(200 * MB)
    expect(summary.rssBytes.growth).toBe(50 * MB)
    expect(summary.rssBytes.growthPerHour).toBe(50 * MB)
    const top = topCosts(summary, 10)
    expect(top.cpu[0]?.pid).toBe(2)
    expect(top.rss[0]?.pid).toBe(1)
    expect(top.cpu).toHaveLength(2)
  })

  it('does not invent a growth rate for an empty or unordered series', () => {
    expect(summarizeSeries([]).cpu.avg).toBeNull()
    expect(summarizeSeries([{ atMs: 5, processes: [] }]).rssBytes.growthPerHour).toBeNull()
  })
})

describe('checkBudget', () => {
  const flat = (cpu: number, rssMb: number, durationMs: number, count = 2) => {
    const step = count === 1 ? 0 : durationMs
    return Array.from({ length: count }, (_, i) => ({
      atMs: i * step,
      processes: [
        {
          pid: 1,
          ppid: 1,
          cpuPercent: cpu,
          rssBytes: rssMb * MB,
          command: qa,
          role: 'main' as const
        }
      ]
    }))
  }

  it('passes a long idle sample inside the budget and does not pass a short one', () => {
    const good = checkBudget({ scenario: 'idle', host: 'darwin', samples: flat(0.4, 200, 5 * 60 * 1000) })
    expect(good.status).toBe('pass')
    expect(good.lines.find((line) => line.id === 'idle-cpu')?.status).toBe('pass')
    const brief = checkBudget({ scenario: 'idle', host: 'darwin', samples: flat(0.1, 10, 10_000) })
    expect(brief.status).toBe('unknown')
    expect(brief.lines.find((line) => line.id === 'idle-cpu')?.status).toBe('unknown')
  })

  it('fails an idle sample that sits over 1% CPU or 350 MB', () => {
    const hot = checkBudget({ scenario: 'idle', host: 'darwin', samples: flat(1.2, 100, 5 * 60 * 1000) })
    expect(hot.status).toBe('fail')
    const fat = checkBudget({ scenario: 'idle', host: 'win32', samples: flat(0.2, 400, 5 * 60 * 1000) })
    expect(fat.status).toBe('fail')
  })

  it('applies the Apple listening cap on darwin and leaves Windows unknown', () => {
    const ok = checkBudget({
      scenario: 'listening',
      host: 'darwin',
      samples: flat(10, 500, 60 * 60 * 1000)
    })
    expect(ok.lines.find((line) => line.id === 'listening-cpu')?.status).toBe('pass')
    expect(ok.lines.find((line) => line.id === 'listening-windows')?.status).toBe('unknown')
    const windows = ok.lines.find((line) => line.id === 'listening-windows')
    expect(windows?.check).toMatch(/sample-metis\.mjs --scenario listening/)
    expect(ok.lines.find((line) => line.id === 'listening-windows')?.check).toMatch(/check-budget\.mjs/)
    const hot = checkBudget({
      scenario: 'listening',
      host: 'darwin',
      samples: flat(16, 500, 60 * 60 * 1000)
    })
    expect(hot.status).toBe('fail')
  })

  it('applies the Windows listening cap only on a Windows host', () => {
    const ok = checkBudget({
      scenario: 'listening',
      host: 'win32',
      samples: flat(20, 500, 60 * 60 * 1000)
    })
    expect(ok.status).toBe('pass')
    const hot = checkBudget({
      scenario: 'listening',
      host: 'win32',
      samples: flat(26, 500, 60 * 60 * 1000)
    })
    expect(hot.status).toBe('fail')
    const growing = checkBudget({
      scenario: 'listening',
      host: 'darwin',
      samples: [
        {
          atMs: 0,
          processes: [{ pid: 1, ppid: 1, cpuPercent: 1, rssBytes: 100 * MB, command: qa, role: 'main' }]
        },
        {
          atMs: 60 * 60 * 1000,
          processes: [{ pid: 1, ppid: 1, cpuPercent: 1, rssBytes: 160 * MB, command: qa, role: 'main' }]
        }
      ]
    })
    expect(growing.lines.find((line) => line.id === 'listening-leak')?.status).toBe('fail')
  })

  it('checks dictation and launch only when those timings were measured', () => {
    const missing = checkBudget({ scenario: 'dictation', host: 'darwin', samples: [] })
    expect(missing.lines.find((line) => line.id === 'dictation-first-text')?.status).toBe('unknown')
    const fast = checkBudget({
      scenario: 'dictation',
      host: 'darwin',
      samples: [],
      dictation: { firstTextMs: 699, cpuIdleWithinMs: 5_000 }
    })
    expect(fast.status).toBe('pass')
    const slow = checkBudget({
      scenario: 'dictation',
      host: 'darwin',
      samples: [],
      dictation: { firstTextMs: 700, cpuIdleWithinMs: 5_001 }
    })
    expect(slow.status).toBe('fail')
    const launch = checkBudget({
      scenario: 'launch',
      host: 'darwin',
      samples: [],
      launch: { coldStartMs: 1_999, frameP95Ms: 19 }
    })
    expect(launch.status).toBe('pass')
    const stutter = checkBudget({
      scenario: 'launch',
      host: 'win32',
      samples: [],
      launch: { coldStartMs: 2_000, frameP95Ms: 20 }
    })
    expect(stutter.status).toBe('fail')
  })

  it('does not pass when no QA process was sampled', () => {
    const empty = checkBudget({
      scenario: 'idle',
      host: 'darwin',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 5 * 60 * 1000, processes: [] }
      ]
    })
    expect(empty.status).toBe('unknown')
  })
})

describe('collectSamples', () => {
  it('sleeps one second between samples and stops when a production process appears', async () => {
    const sleep = vi.fn(async () => {})
    const listProcesses = vi
      .fn()
      .mockResolvedValueOnce([row(1, 0, 0.1, 10, `${qa} --bundle-id=${QA_BUNDLE_ID}`)])
      .mockResolvedValueOnce([row(2, 0, 1, 10, 'Metis --bundle-id=com.mantu.asktoto')])
    const now = vi.fn().mockReturnValueOnce(10).mockReturnValueOnce(1_010)
    const sampled = await collectSamples({ seconds: 2, listProcesses, sleep, now })
    expect(sampled).toEqual({ ok: false, reason: 'production-identity' })
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(1_000)
    await expect(collectSamples({ seconds: 0, listProcesses, sleep, now })).rejects.toThrow(/seconds/)
  })
})

describe('sample and check commands', () => {
  it('writes a report from injected samples and checks it without launching the app', async () => {
    const writes: string[] = []
    const code = await runSampleCli(['--scenario', 'idle', '--seconds', '1', '--host', 'darwin'], {
      listProcesses: async () => [row(1, 0, 0.2, 100, `${qa} --bundle-id=${QA_BUNDLE_ID}`)],
      sleep: async () => {},
      now: () => 50,
      write: (text) => {
        writes.push(text)
      }
    })
    expect(code).toBe(0)
    const report = JSON.parse(writes[0] ?? '{}') as { scenario: string; samples: unknown[] }
    expect(report.scenario).toBe('idle')
    expect(report.samples).toHaveLength(1)
    const checked = await runCheckCli(['report.json'], async () => JSON.stringify(report))
    expect(checked.exitCode).toBe(2)
    expect(checked.text).toMatch(/unknown/)
  })

  it('rejects a missing report and a report that is not JSON', async () => {
    expect((await runCheckCli([], async () => '')).exitCode).toBe(2)
    expect((await runCheckCli(['x.json'], async () => 'not-json')).exitCode).toBe(2)
  })

  it('uses the injected platform when the report omits --host', async () => {
    const writes: string[] = []
    const code = await runSampleCli(['--scenario', 'listening', '--seconds', '1'], {
      listProcesses: async () => [],
      sleep: async () => {},
      now: () => 0,
      write: (text) => {
        writes.push(text)
      },
      platform: 'win32'
    })
    expect(code).toBe(0)
    expect((JSON.parse(writes[0] ?? '{}') as { host: string }).host).toBe('win32')
    writes.length = 0
    const pinned = await runSampleCli(['--scenario', 'idle', '--seconds', '1', '--host', 'darwin'], {
      listProcesses: async () => [],
      sleep: async () => {},
      now: () => 0,
      write: (text) => {
        writes.push(text)
      },
      platform: 'win32'
    })
    expect(pinned).toBe(0)
    expect((JSON.parse(writes[0] ?? '{}') as { host: string }).host).toBe('darwin')
  })
})

describe('sample window', () => {
  const point = (atMs: number, cpu = 0.4, rssMb = 200) => ({
    atMs,
    processes: [
      {
        pid: 1,
        ppid: 1,
        cpuPercent: cpu,
        rssBytes: rssMb * MB,
        command: qa,
        role: 'main' as const
      }
    ]
  })

  it('counts 300 one-second ticks as the five minute idle window, not a stuck clock', () => {
    const samples = Array.from({ length: 300 }, (_, i) => point(i * SAMPLE_INTERVAL_MS))
    expect(checkBudget({ scenario: 'idle', host: 'darwin', samples }).status).toBe('pass')
    const early = Array.from({ length: 300 }, (_, i) => point(i * 999))
    expect(checkBudget({ scenario: 'idle', host: 'darwin', samples: early }).status).toBe('pass')
    const stuck = Array.from({ length: 300 }, () => point(0))
    expect(checkBudget({ scenario: 'idle', host: 'darwin', samples: stuck }).status).toBe('unknown')
  })

  it('counts 3600 one-second ticks as the leak window and does not pass a short listen', () => {
    const listening = Array.from({ length: 3600 }, (_, i) => point(i * SAMPLE_INTERVAL_MS, 10, 500))
    const leak = checkBudget({ scenario: 'listening', host: 'darwin', samples: listening })
    expect(leak.lines.find((line) => line.id === 'listening-leak')?.status).toBe('pass')
    expect(leak.lines.find((line) => line.id === 'listening-cpu')?.status).toBe('pass')
    const brief = checkBudget({
      scenario: 'listening',
      host: 'win32',
      samples: [point(0, 10, 500), point(10_000, 10, 500)]
    })
    expect(brief.lines.find((line) => line.id === 'listening-cpu')?.status).toBe('unknown')
    expect(brief.lines.find((line) => line.id === 'listening-rss')?.status).toBe('unknown')
    expect(brief.lines.find((line) => line.id === 'listening-leak')?.status).toBe('unknown')
  })

  it('a 300 second capture from the sampler lands inside the idle gate', async () => {
    let at = 0
    const sampled = await collectSamples({
      seconds: 300,
      listProcesses: async () => [row(1, 0, 0.4, 200, `${qa} --bundle-id=${QA_BUNDLE_ID}`)],
      sleep: async () => {
        at += SAMPLE_INTERVAL_MS
      },
      now: () => at
    })
    expect(sampled.ok).toBe(true)
    if (!sampled.ok) return
    expect(checkBudget({ scenario: 'idle', host: 'darwin', samples: sampled.samples }).status).toBe('pass')
  })
})

const WIN_QA = 'C:\\qa\\Metis.exe'
const WIN_SHIP = 'C:\\Program Files\\Metis\\Metis.exe'

function winSelected(
  commands: { pid: number; ppid: number; cpu: number; rssMb: number; command: string }[],
  qaExecutable = WIN_QA
) {
  return selectMetisTree(
    commands.map((item) => row(item.pid, item.ppid, item.cpu, item.rssMb, item.command)),
    { qaExecutable }
  )
}

function gradeWindowsListen(cpuMain: number, cpuChild: number, rssMain = 400, rssChild = 100) {
  const selected = winSelected([
    { pid: 10, ppid: 1, cpu: cpuMain, rssMb: rssMain, command: WIN_QA },
    { pid: 11, ppid: 10, cpu: cpuChild, rssMb: rssChild, command: `${WIN_QA} --type=renderer` }
  ])
  if (!selected.ok) return { status: 'production-identity' as const, lines: [] }
  return checkBudget({
    scenario: 'listening',
    host: 'win32',
    samples: [
      { atMs: 0, processes: selected.processes },
      { atMs: 60 * 60 * 1000, processes: selected.processes }
    ]
  })
}

describe('Windows QA exe selection', () => {
  it('selects C:\\qa\\Metis.exe and its renderer child', () => {
    const selected = winSelected([
      { pid: 10, ppid: 1, cpu: 20, rssMb: 400, command: WIN_QA },
      { pid: 11, ppid: 10, cpu: 4, rssMb: 120, command: `${WIN_QA} --type=renderer` }
    ])
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [10, 'main'],
      [11, 'renderer']
    ])
  })

  it('selects quoted, slashed, cased, and prefixed command lines, plus helper roles', () => {
    const selected = winSelected([
      { pid: 10, ppid: 1, cpu: 1, rssMb: 10, command: '"C:\\qa\\Metis.exe"' },
      { pid: 11, ppid: 10, cpu: 1, rssMb: 10, command: 'C:/qa/Metis.exe --type=renderer' },
      { pid: 12, ppid: 10, cpu: 1, rssMb: 10, command: 'C:\\QA\\metis.EXE --type=utility' },
      { pid: 13, ppid: 10, cpu: 1, rssMb: 10, command: '\\\\?\\C:\\qa\\Metis.exe --type=worker' },
      { pid: 14, ppid: 11, cpu: 1, rssMb: 10, command: 'C:\\qa\\Metis Helper.exe --type=gpu-process' },
      { pid: 15, ppid: 1, cpu: 9, rssMb: 9, command: 'C:\\Windows\\notepad.exe' },
      { pid: 0, ppid: 1, cpu: 1, rssMb: 1, command: WIN_QA },
      { pid: 16, ppid: 10, cpu: Number.NaN, rssMb: 1, command: WIN_QA },
      { pid: 17, ppid: 10, cpu: 1, rssMb: -1, command: WIN_QA }
    ])
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [10, 'main'],
      [11, 'renderer'],
      [12, 'utility'],
      [13, 'worker'],
      [14, 'helper']
    ])
  })

  it('does not select C:\\qa\\Metis.exe unless the harness names that exe or a QA marker', () => {
    expect(selectMetisTree([row(10, 1, 1, 10, WIN_QA)])).toEqual({ ok: true, processes: [] })
    expect(selectMetisTree([row(10, 1, 1, 10, WIN_QA)], null)).toEqual({ ok: true, processes: [] })
    const marked = selectMetisTree([
      row(10, 1, 1, 10, `${WIN_QA} --asktoto-qa`),
      row(11, 10, 1, 10, `${WIN_QA} --type=renderer`)
    ])
    expect(marked.ok).toBe(true)
    if (!marked.ok) return
    expect(marked.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [10, 'main'],
      [11, 'renderer']
    ])
  })

  it('refuses a shipping Metis.exe that has no QA marker', () => {
    const shipping = [
      WIN_SHIP,
      '"C:\\Program Files\\Metis\\Metis.exe"',
      'C:\\Program Files (x86)\\Metis\\Metis.exe',
      'C:\\Program Files\\Métis\\Metis.exe',
      'C:\\PROGRAM FILES\\METIS\\METIS.EXE',
      'C:\\qa\\AppData\\Local\\Programs\\Metis\\Metis.exe',
      `${WIN_SHIP} --type=renderer`
    ]
    for (const command of shipping) {
      expect(winSelected([{ pid: 20, ppid: 1, cpu: 40, rssMb: 800, command }])).toEqual({
        ok: false,
        reason: 'production-identity'
      })
    }
    expect(winSelected([{ pid: 20, ppid: 1, cpu: 40, rssMb: 800, command: WIN_SHIP }], WIN_SHIP)).toEqual({
      ok: false,
      reason: 'production-identity'
    })
  })

  it('refuses a shipping install parented under the QA exe, and keeps a same-exe renderer', () => {
    const mixed = winSelected([
      { pid: 10, ppid: 1, cpu: 1, rssMb: 10, command: WIN_QA },
      { pid: 11, ppid: 10, cpu: 1, rssMb: 10, command: 'C:\\qa\\Metis Helper.exe' },
      { pid: 20, ppid: 11, cpu: 40, rssMb: 800, command: WIN_SHIP }
    ])
    expect(mixed).toEqual({ ok: false, reason: 'production-identity' })
    const marked = selectMetisTree([
      row(20, 1, 10, 200, `${WIN_SHIP} --asktoto-qa`),
      row(11, 20, 1, 10, 'C:\\qa\\Metis Helper.exe'),
      row(21, 11, 1, 40, `${WIN_SHIP} --type=renderer`)
    ])
    expect(marked.ok).toBe(true)
    if (!marked.ok) return
    expect(marked.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [20, 'main'],
      [11, 'helper'],
      [21, 'renderer']
    ])
  })

  it('selects only the launched exe when another Metis.exe is running', () => {
    const selected = winSelected([
      { pid: 10, ppid: 1, cpu: 1, rssMb: 10, command: `  ${WIN_QA}` },
      { pid: 11, ppid: 99, cpu: 4, rssMb: 80, command: `${WIN_QA} --type=renderer` },
      { pid: 30, ppid: 1, cpu: 9, rssMb: 90, command: 'C:\\other\\Metis.exe' }
    ], 'C:/qa/Metis.exe ')
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [10, 'main'],
      [11, 'main']
    ])
  })

  it('refuses the sample when a shipping install is listed beside the QA exe', () => {
    const selected = winSelected([
      { pid: 10, ppid: 1, cpu: 1, rssMb: 10, command: WIN_QA },
      { pid: 20, ppid: 1, cpu: 40, rssMb: 800, command: WIN_SHIP }
    ])
    expect(selected).toEqual({ ok: false, reason: 'production-identity' })
  })

  it('keeps a marked shipping parent and the renderer child that omits the marker', () => {
    const selected = selectMetisTree([
      row(20, 1, 10, 200, `${WIN_SHIP} --asktoto-qa`),
      row(21, 20, 1, 40, `${WIN_SHIP} --type=renderer`)
    ])
    expect(selected.ok).toBe(true)
    if (!selected.ok) return
    expect(selected.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [20, 'main'],
      [21, 'renderer']
    ])
  })

  it('still selects darwin Metis QA and asktoto-qa without a Windows exe', () => {
    const qa = selectMetisTree([row(7, 1, 0.2, 40, '/opt/asktoto-qa/Metis')])
    expect(qa.ok).toBe(true)
    if (!qa.ok) return
    expect(qa.processes.map((proc) => proc.pid)).toEqual([7])
    const named = selectMetisTree([row(8, 1, 0.2, 40, 'Metis QA')])
    expect(named.ok).toBe(true)
    if (!named.ok) return
    expect(named.processes.map((proc) => proc.pid)).toEqual([8])
  })

  it('fails a Windows listen over 25 and passes one at 20, summed across the tree', () => {
    const quiet = gradeWindowsListen(15, 5)
    expect(quiet.status).toBe('pass')
    expect(JSON.stringify(quiet)).not.toContain('Users\\')
    expect(JSON.stringify(quiet)).not.toContain('ASKTOTO_USERDATA')
    expect(gradeWindowsListen(20, 6).status).toBe('fail')
    expect(gradeWindowsListen(25, 0).status).toBe('fail')
    expect(gradeWindowsListen(10, 0, 500, 400).status).toBe('fail')
    expect(gradeWindowsListen(10, 0, 500, 399).status).toBe('pass')
  })

  it('fails a long Windows sample that never saw the QA process and does not pass on unknown', () => {
    const missed = checkBudget({
      scenario: 'listening',
      host: 'win32',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 60 * 60 * 1000, processes: [] }
      ]
    })
    expect(missed.status).toBe('fail')
    expect(missed.lines.find((line) => line.id === 'listening-cpu')?.status).toBe('fail')
    expect(missed.lines.find((line) => line.id === 'listening-rss')?.status).toBe('fail')
    expect(missed.lines.find((line) => line.id === 'listening-leak')?.status).toBe('fail')
    const idle = checkBudget({
      scenario: 'idle',
      host: 'win32',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 5 * 60 * 1000, processes: [] }
      ]
    })
    expect(idle.status).toBe('fail')
    expect(idle.lines.every((line) => line.detail === 'QA process was not in the sample')).toBe(true)
  })

  it('names the QA exe on a Windows idle retry', () => {
    const retry =
      'node scripts/perf/sample-metis.mjs --scenario idle --seconds 300 --host win32 --exe <qa-exe>'
    const missed = checkBudget({
      scenario: 'idle',
      host: 'win32',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 5 * 60 * 1000, processes: [] }
      ]
    })
    expect(missed.status).toBe('fail')
    expect(missed.lines.every((line) => line.check === retry)).toBe(true)
    expect(JSON.stringify(missed)).not.toContain('ASKTOTO_USERDATA')
    expect(JSON.stringify(missed)).not.toContain('Users\\')
    const quiet = checkBudget({
      scenario: 'idle',
      host: 'win32',
      samples: [
        {
          atMs: 0,
          processes: [
            { pid: 1, ppid: 0, cpuPercent: 0.2, rssBytes: 200 * MB, command: WIN_QA, role: 'main' as const }
          ]
        },
        {
          atMs: 5 * 60 * 1000,
          processes: [
            { pid: 1, ppid: 0, cpuPercent: 0.2, rssBytes: 200 * MB, command: WIN_QA, role: 'main' as const }
          ]
        }
      ]
    })
    expect(quiet.status).toBe('pass')
    expect(quiet.lines.every((line) => line.check === retry)).toBe(true)
    const brief = checkBudget({
      scenario: 'idle',
      host: 'win32',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 10_000, processes: [] }
      ]
    })
    expect(brief.status).toBe('unknown')
    expect(brief.lines.every((line) => line.check === retry)).toBe(true)
    const darwin = checkBudget({
      scenario: 'idle',
      host: 'darwin',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 5 * 60 * 1000, processes: [] }
      ]
    })
    const darwinCheck = 'node scripts/perf/sample-metis.mjs --scenario idle --seconds 300'
    expect(darwin.status).toBe('unknown')
    expect(darwin.lines.every((line) => line.check === darwinCheck)).toBe(true)
  })

  it('leaves a short empty Windows sample unknown', () => {
    const brief = checkBudget({
      scenario: 'listening',
      host: 'win32',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 10_000, processes: [] }
      ]
    })
    expect(brief.status).toBe('unknown')
    expect(brief.lines.find((line) => line.id === 'listening-cpu')?.status).toBe('unknown')
    const earlyIdle = checkBudget({
      scenario: 'idle',
      host: 'win32',
      samples: [
        { atMs: 0, processes: [] },
        { atMs: 10_000, processes: [] }
      ]
    })
    expect(earlyIdle.status).toBe('unknown')
  })

  it('passes a five minute Windows idle capture of the launched exe and leaves a short listen unknown', async () => {
    let at = 0
    const sampled = await collectSamples({
      seconds: 300,
      qaExecutable: WIN_QA,
      listProcesses: async () => [row(1, 0, 0.4, 200, WIN_QA)],
      sleep: async () => {
        at += SAMPLE_INTERVAL_MS
      },
      now: () => at
    })
    expect(sampled.ok).toBe(true)
    if (!sampled.ok) return
    expect(checkBudget({ scenario: 'idle', host: 'win32', samples: sampled.samples }).status).toBe('pass')
    const seen = checkBudget({
      scenario: 'listening',
      host: 'win32',
      samples: [
        { atMs: 0, processes: sampled.samples[0]?.processes ?? [] },
        { atMs: 5 * 60 * 1000, processes: sampled.samples[0]?.processes ?? [] }
      ]
    })
    expect(seen.lines.find((line) => line.id === 'listening-cpu')?.status).toBe('pass')
    expect(seen.lines.find((line) => line.id === 'listening-leak')?.status).toBe('unknown')
    expect(seen.status).toBe('unknown')
  })

  it('stops sampling when the process list contains a shipping install', async () => {
    const sleep = vi.fn(async () => {})
    const sampled = await collectSamples({
      seconds: 2,
      qaExecutable: WIN_QA,
      listProcesses: async () => [row(20, 1, 40, 800, WIN_SHIP)],
      sleep,
      now: () => 0
    })
    expect(sampled).toEqual({ ok: false, reason: 'production-identity' })
    expect(sleep).not.toHaveBeenCalled()
  })

  it('samples the exe the harness passes with --exe', async () => {
    const writes: string[] = []
    const code = await runSampleCli(
      ['--scenario', 'listening', '--seconds', '1', '--host', 'win32', '--exe', WIN_QA],
      {
        listProcesses: async () => [
          row(10, 1, 20, 400, WIN_QA),
          row(11, 10, 1, 80, `${WIN_QA} --type=renderer`),
          row(12, 1, 1, 10, 'C:\\Windows\\notepad.exe')
        ],
        sleep: async () => {},
        now: () => 0,
        write: (text) => {
          writes.push(text)
        },
        platform: 'win32'
      }
    )
    expect(code).toBe(0)
    const report = JSON.parse(writes[0] ?? '{}') as { samples: { processes: { pid: number; role: string }[] }[] }
    expect(report.samples[0]?.processes.map((proc) => [proc.pid, proc.role])).toEqual([
      [10, 'main'],
      [11, 'renderer']
    ])
    expect(writes.join('\n')).not.toContain('Users\\')
  })
})
