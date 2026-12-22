// R2: the Windows packaged app must be measured in CI. Parsing, process-tree maths and the verdict rule, on any host.
import { describe, expect, it } from 'vitest'
import { evaluate, loadBudgets, platformMetrics } from './measure-packaged.mjs'
import { parseWindowWatch, parseWindowsSample } from './lib/windows-host.mjs'
import { summariseStream, summaryMarkdown } from './measure-windows.mjs'

const ROOT = 'C:\\build\\win-unpacked'
const row = (pid: number, ppid: number, started: number, exe: string, cmd: string, ws: number, cpu100ns: number) => ({
  pid,
  ppid,
  started,
  exe,
  cmd,
  ws,
  cpu100ns
})

describe('parseWindowsSample', () => {
  const output = JSON.stringify({
    at: 5000,
    rows: [
      row(10, 1, 100, `${ROOT}\\Metis.exe`, 'Metis.exe', 1000, 20_000_000),
      row(11, 10, 101, `${ROOT}\\Metis.exe`, 'Metis.exe --type=renderer', 300, 5_000_000),
      row(12, 11, 102, 'C:\\Windows\\System32\\powershell.exe', 'powershell.exe -File x', 70, 0),
      row(13, 10, 50, 'C:\\other\\stale.exe', 'stale.exe', 999, 0),
      row(14, 1, 100, 'C:\\other\\Metis.exe', 'Metis.exe', 999, 0)
    ]
  })

  it('keeps the app tree only, with working set bytes and CPU seconds', () => {
    const sample = parseWindowsSample(output, { mainPid: 10, installRoot: ROOT })
    expect(sample.wallMs).toBe(5000)
    expect(sample.mainAlive).toBe(true)
    // 13 is older than its recorded parent (reused pid) and 14 is a same-named stranger: neither is owned.
    expect(sample.processes.map((p) => p.pid).sort()).toEqual([10, 11, 12])
    expect(sample.processes.find((p) => p.pid === 10)).toMatchObject({ kind: 'main', rssBytes: 1000, cpuSeconds: 2 })
    expect(sample.processes.find((p) => p.pid === 11)).toMatchObject({ kind: 'renderer', cpuSeconds: 0.5 })
  })

  it('throws on output that is not the expected JSON, so a broken query is never a zero', () => {
    expect(() => parseWindowsSample('Get-CimInstance : Access denied', { mainPid: 10, installRoot: ROOT })).toThrow()
  })
})

describe('parseWindowWatch', () => {
  it('times the first visible window and accepts a product title', () => {
    expect(parseWindowWatch('ARMED\r\nWINDOW 1500\r\nTITLE 2100 Métis\r\n')).toEqual({
      windowAt: 1500,
      verdict: 'healthy'
    })
  })
  it('reports an error dialog and a window that never came', () => {
    expect(parseWindowWatch('ARMED\nWINDOW 10\nTITLE 11 Error\n').verdict).toBe('error-dialog')
    expect(parseWindowWatch('ARMED\n')).toEqual({ windowAt: null, verdict: 'timeout' })
  })
})

describe('summariseStream', () => {
  it('turns frame gaps and renderer task time into worst frame, slow frames and busy percent', () => {
    expect(summariseStream({ gaps: [16, 40, 250, 17], taskSeconds: 3, seconds: 10 })).toEqual({
      streamWorstFrameMs: { value: 250 },
      streamSlowFrames: { value: 2 },
      streamRendererBusyPercent: { value: 30 }
    })
  })
  it('is not a measurement when no frame was seen', () => {
    const none = summariseStream({ gaps: [], taskSeconds: 0, seconds: 10 })
    expect(none.streamWorstFrameMs).toHaveProperty('notMeasured')
  })
})

describe('Windows verdict: a metric that should be measured may not be missing', () => {
  const budgets = loadBudgets()
  const all = () => Object.fromEntries(platformMetrics(budgets, 'win32').map((key) => [key, { value: 1 }]))

  it('passes when everything is measured, and over-budget values stay report-only', () => {
    const result = evaluate(budgets, 'win32', { ...all(), idleCpuPercent: { value: 90 } })
    expect(result.verdict).toBe('PASS')
    expect(result.metrics.idleCpuPercent.status).toBe('OVER_BUDGET_REPORT_ONLY')
  })

  it.each([
    'coldLaunchMs',
    'windowVisibleMs',
    'idleCpuPercent',
    'hiddenIdleCpuPercent',
    'residentMemoryBytes',
    'helperProcessCount',
    'mainStallMs'
  ])('fails when %s is missing', (key) => {
    const result = evaluate(budgets, 'win32', { ...all(), [key]: { notMeasured: 'broken' } })
    expect(result.verdict).toBe('FAIL')
    expect(result.missing).toEqual([key])
  })

  it('does not fail on the streaming figures, which depend on the runner trusting a throwaway certificate', () => {
    const measured = { ...all(), streamWorstFrameMs: { notMeasured: 'no answer' } }
    expect(evaluate(budgets, 'win32', measured).verdict).toBe('PASS')
  })

  it('leaves the macOS rule unchanged: NOT_MEASURED never fails there', () => {
    expect(evaluate(budgets, 'darwin', {}).verdict).toBe('PASS')
  })

  it('prints every metric in the job summary', () => {
    const markdown = summaryMarkdown({
      platform: 'win32',
      verdict: 'PASS',
      metrics: { idleCpuPercent: { value: 3.5, status: 'PASS', budget: { max: 5 } } }
    })
    expect(markdown).toContain('| idleCpuPercent | 3.5 | 5 | PASS |')
  })
})
