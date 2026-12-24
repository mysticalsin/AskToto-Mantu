// R2: the Windows packaged app must be measured in CI. Parsing, process-tree maths and the verdict rule, on any host.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { evaluate, loadBudgets, platformMetrics, sampleIdleWindow } from './measure-packaged.mjs'
import { allowNoSsoOnRunner } from './lib/managed-config.mjs'
import { trustOnRunner } from './lib/stream-mock.mjs'
import { isHostedRunner, parseWindowWatch, parseWindowsSample, quitApp } from './lib/windows-host.mjs'
import {
  cleanUp,
  grewToTheEnd,
  refuseWrongScreen,
  setLayout,
  summariseStream,
  summaryMarkdown
} from './measure-windows.mjs'
import { parseProcessTable } from './owned-processes.mjs'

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

  it('reads output that starts with a byte order mark', () => {
    expect(parseWindowsSample(`\uFEFF${output}`, { mainPid: 10, installRoot: ROOT }).mainAlive).toBe(true)
    const table = `\uFEFF${JSON.stringify([row(10, 1, 100, `${ROOT}\\Metis.exe`, '', 1, 1)])}`
    expect(parseProcessTable('win32', table)).toHaveLength(1)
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
    expect(summariseStream({ gaps: [16, 40, 250, 17], taskSeconds: 3, seconds: 10, answerGrew: true })).toEqual({
      streamWorstFrameMs: { value: 250 },
      streamSlowFrames: { value: 2 },
      streamRendererBusyPercent: { value: 30 }
    })
  })
  it('is not a measurement when no frame was seen', () => {
    const none = summariseStream({ gaps: [], taskSeconds: 0, seconds: 10, answerGrew: true })
    expect(none.streamWorstFrameMs).toHaveProperty('notMeasured')
  })
  it('is not a measurement when the answer stopped growing', () => {
    const still = summariseStream({ gaps: [16], taskSeconds: 1, seconds: 10, answerGrew: false })
    expect(still.streamWorstFrameMs).toHaveProperty('notMeasured')
  })
})

describe('Windows verdict: a metric that should be measured may not be missing', () => {
  const budgets = loadBudgets()
  const all = () => Object.fromEntries(platformMetrics(budgets, 'win32').map((key) => [key, { value: 1 }]))

  it('fails over a limit, and only reports a value between its target and a higher limit', () => {
    const withValue = (key: string, value: number) => evaluate(budgets, 'win32', { ...all(), [key]: { value } })
    expect(evaluate(budgets, 'win32', all()).verdict).toBe('PASS')
    expect(withValue('idleCpuPercent', 90)).toMatchObject({
      verdict: 'FAIL',
      metrics: { idleCpuPercent: { status: 'FAIL' } }
    })
    expect(withValue('hiddenIdleCpuPercent', 7)).toMatchObject({
      verdict: 'PASS',
      metrics: { hiddenIdleCpuPercent: { status: 'OVER_BUDGET_REPORT_ONLY' } }
    })
    expect(withValue('hiddenIdleCpuPercent', 11).verdict).toBe('FAIL')
  })

  it('has a number that fails the job for every figure of both systems', () => {
    for (const platform of ['darwin', 'win32']) {
      for (const key of platformMetrics(budgets, platform)) {
        const { max, enforced, failAbove } = budgets.platforms[platform][key]
        if (enforced === false) expect(failAbove, `${platform} ${key}`).toBeGreaterThan(max)
        else expect(max, `${platform} ${key}`).toBeGreaterThan(0)
      }
    }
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

  it('keeps an error text inside its summary table cell', () => {
    const markdown = summaryMarkdown({
      platform: 'win32',
      verdict: 'FAIL',
      metrics: { mainStallMs: { value: null, reason: 'a | b\r\nc', status: 'NOT_MEASURED', budget: { max: 100 } } }
    })
    expect(markdown).toContain('| mainStallMs | a / b c | 100 | 100 | NOT_MEASURED |')
  })

  it('says what launch and memory figures are', () => {
    const { coldLaunchMs, residentMemoryBytes } = budgets.platforms.win32
    expect(coldLaunchMs.label).toContain('onboarding screen')
    expect(residentMemoryBytes.label).toContain('summed working set')
  })

  it('says which figures were taken with a machine policy present', () => {
    const { win32 } = budgets.platforms
    for (const key of ['mainStallMs', 'streamFirstTextMs', 'residentMemoryBytes', 'helperProcessCount']) {
      expect(win32[key].label).toContain('with a machine policy present')
    }
    expect(win32.coldLaunchMs.label).toContain('no machine policy')
  })

  it('prints every metric in the job summary', () => {
    const markdown = summaryMarkdown({
      platform: 'win32',
      verdict: 'PASS',
      metrics: { hiddenIdleCpuPercent: { value: 3.5, status: 'PASS', budget: { max: 5, failAbove: 10 } } }
    })
    expect(markdown).toContain('| hiddenIdleCpuPercent | 3.5 | 5 | 10 | PASS |')
  })
})

describe('idle figures are refused when the app is dead or on the wrong screen', () => {
  const measured = {
    idleCpuPercent: { value: 2 },
    residentMemoryBytes: { value: 1 },
    helperProcessCount: { value: 3 }
  }
  const bar = { view: 'answer:bar:idle:notx', ask: true, layout: 'bar' }

  it('needs main alive in every sample', async () => {
    let clock = 0
    const result = await sampleIdleWindow({
      deps: {
        now: () => clock,
        sleep: async (ms: number) => void (clock += ms),
        sample: () => ({ wallMs: clock, mainAlive: clock === 0, processes: [] })
      },
      child: { pid: 1, exited: () => false },
      windowMs: 10,
      intervalMs: 5
    })
    expect(result.idleCpuPercent).toHaveProperty('notMeasured')
  })

  it('accepts the idle bar and the hidden overlay', () => {
    expect(refuseWrongScreen(measured, bar, 'bar')).toEqual(measured)
    expect(refuseWrongScreen(measured, { ...bar, ask: false, layout: 'hide' }, 'hide')).toEqual(measured)
  })

  it.each([
    ['the sign-in wall', { view: '', ask: false, layout: 'bar' }],
    ['an open panel', { ...bar, view: 'settings:panel:idle:notx' }],
    ['a bar without its input', { ...bar, ask: false }],
    ['another layout', { ...bar, layout: 'hide' }]
  ])('refuses %s', (_name, surface) => {
    expect(refuseWrongScreen(measured, surface, 'bar').idleCpuPercent).toHaveProperty('notMeasured')
  })
})

describe('settings that were not applied are a failure', () => {
  const noWait = async () => {}
  const page = (applied: string, enforced: boolean) => ({
    evaluate: async (expression: string) => (expression.includes('authStatus') ? enforced : applied)
  })

  it('names the sign-in wall when the app did not accept the managed config', async () => {
    await expect(setLayout(page('false hide', true), 'bar', noWait)).rejects.toThrow(/managed-config/)
  })
  it('fails when the layout was not saved for another reason', async () => {
    await expect(setLayout(page('true hide', false), 'bar', noWait)).rejects.toThrow(/did not apply the bar layout/)
  })

  it('tries once more after 6 s, past a timed-out permission check', async () => {
    const answers = ['false hide', 'true bar']
    const waits: number[] = []
    await setLayout({ evaluate: async () => answers.shift() }, 'bar', async (ms: number) => void waits.push(ms))
    expect(answers).toEqual([])
    expect(waits[0]).toBe(6000)
  })
})

describe('runner-only changes', () => {
  const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }

  it('treats only a GitHub-hosted runner as one', () => {
    expect(isHostedRunner(hosted)).toBe(true)
    expect(isHostedRunner({ GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' })).toBe(false)
    expect(() => trustOnRunner({ certPath: 'x', cert: '' }, { GITHUB_ACTIONS: 'true' })).toThrow(/hosted/)
  })

  it('writes an admin-only machine config, never over an existing one, and removes it', () => {
    const programData = mkdtempSync(join(tmpdir(), 'metis-programdata-'))
    const env = { ...hosted, ProgramData: programData }
    const file = join(programData, 'Métis', 'managed-config.json')
    const calls: string[][] = []
    try {
      expect(() => allowNoSsoOnRunner({ ProgramData: programData }, () => {})).toThrow(/hosted/)
      const remove = allowNoSsoOnRunner(env, (args: string[]) => calls.push(args))
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ allowNoSso: true, allowDebugSwitches: true })
      expect(calls).toEqual([
        [file, '/inheritance:r', '/grant:r', '*S-1-5-18:(F)', '*S-1-5-32-544:(F)', '*S-1-5-32-545:(R)'],
        [file, '/setowner', '*S-1-5-32-544']
      ])
      expect(() => allowNoSsoOnRunner(env, () => {})).toThrow(/already exists/)
      expect(existsSync(file)).toBe(true)
      remove()
      expect(existsSync(file)).toBe(false)
    } finally {
      rmSync(programData, { recursive: true, force: true })
    }
  })
})

describe('end of the streaming window', () => {
  it('counts an answer only if it was still growing in the last third', () => {
    expect(grewToTheEnd({ start: 10, twoThirds: 20, end: 30 })).toBe(true)
    expect(grewToTheEnd({ start: 10, twoThirds: 30, end: 30 })).toBe(false)
    expect(grewToTheEnd({ start: 30, twoThirds: 30, end: 30 })).toBe(false)
  })
})

describe('clean-up', () => {
  it('runs every step and never throws, so the report survives', () => {
    const ran: string[] = []
    const failing = () => {
      throw new Error('locked')
    }
    expect(() => cleanUp([failing, () => ran.push('next')])).not.toThrow()
    expect(ran).toEqual(['next'])
  })
})

describe('quit', () => {
  const run = (exitsAfterAsk: boolean, leftAfterAsk: number) => {
    const killed: number[] = []
    let asked = false
    let clock = 0
    return quitApp({
      exited: () => asked && exitsAfterAsk,
      remaining: () => (killed.length ? [] : Array.from({ length: leftAfterAsk }, (_, i) => ({ pid: i + 2 }))),
      ask: () => (asked = true),
      kill: (pid: number) => killed.push(pid),
      pid: 1,
      politeMs: 1000,
      wait: async (ms: number) => void (clock += ms),
      now: () => clock
    })
  }

  it('is closed only when the whole tree ended by itself', async () => {
    expect(await run(true, 0)).toBe('closed')
    expect(await run(true, 2)).toBe('killed')
    expect(await run(false, 0)).toBe('killed')
  })
})

describe('the key of the settings', () => {
  it('is waited for before the app is stopped, and a missing key is reported', async () => {
    const { keyIsSaved } = (await import(/* @vite-ignore */ `./${'measure-windows.mjs'}`)) as any
    const answers = [null, '{}', '{"os_crypt":{"encrypted_key":"x"}}']
    let waited = 0
    const read = () => {
      const answer = answers.shift()
      if (answer == null) throw new Error('ENOENT')
      return answer
    }
    const wait = async () => {
      waited += 1
    }
    expect(await keyIsSaved('profile', { read, wait })).toBe(true)
    expect(waited).toBe(2)
    expect(await keyIsSaved('profile', { read: () => '{}', wait, timeoutMs: 1000 })).toBe(false)
  })
})
