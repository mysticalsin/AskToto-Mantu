import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildReport, evaluate, loadBudgets, measureLaunch, measureSizes, resolveBinding } from './measure-packaged.mjs'

const dirs: string[] = []
function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'measure-packaged-')))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const SHA = 'a'.repeat(40)

function macApp(root: string, asarBytes: number): string {
  const app = join(root, 'Metis.app')
  mkdirSync(join(app, 'Contents', 'Resources'), { recursive: true })
  writeFileSync(join(app, 'Contents', 'Resources', 'app.asar'), Buffer.alloc(asarBytes, 1))
  writeFileSync(join(app, 'Contents', 'Info.plist'), 'xx')
  return app
}

describe('budgets file', () => {
  it('declares every metric for darwin and win32 with a basis, and a reason for each non-enforced one', () => {
    const budgets = loadBudgets()
    for (const platform of ['darwin', 'win32']) {
      const metrics = budgets.platforms[platform]
      expect(Object.keys(metrics).sort()).toEqual(
        [
          'appAsarBytes',
          'coldLaunchMs',
          'helperProcessCount',
          'idleCpuPercent',
          'installerBytes',
          'residentMemoryBytes'
        ].sort()
      )
      for (const budget of Object.values(metrics) as any[]) {
        expect(['PROVIDED', 'PROPOSED']).toContain(budget.basis)
        expect(budget.max).toBeGreaterThan(0)
        if (budget.enforced === false) expect(budget.reason).toBeTruthy()
        if (budget.basis === 'PROVIDED') expect(budget.source).toBeTruthy()
      }
    }
  })
})

describe('measureSizes', () => {
  it('measures a macOS app tree, app.asar and installer, with hashes', () => {
    const root = temp()
    const app = macApp(root, 1000)
    const installer = join(root, 'Metis.dmg')
    writeFileSync(installer, Buffer.alloc(500, 2))
    const sizes = measureSizes({ platform: 'darwin', appPath: app, installerPath: installer })
    expect(sizes.appAsarBytes).toEqual({ value: 1000 })
    expect(sizes.installerBytes).toEqual({ value: 500 })
    expect(sizes.appTreeBytes).toBe(1002)
    expect(sizes.appAsarSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(sizes.installerSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('finds resources/app.asar beside a Windows executable', () => {
    const root = temp()
    mkdirSync(join(root, 'resources'))
    writeFileSync(join(root, 'resources', 'app.asar'), Buffer.alloc(40))
    writeFileSync(join(root, 'Metis.exe'), 'x')
    const sizes = measureSizes({ platform: 'win32', appPath: join(root, 'Metis.exe'), installerPath: undefined })
    expect(sizes.appAsarBytes).toEqual({ value: 40 })
  })

  it('reports NOT_MEASURED, never zero, for a missing installer or asar', () => {
    const root = temp()
    mkdirSync(join(root, 'Empty.app'))
    const sizes = measureSizes({ platform: 'darwin', appPath: join(root, 'Empty.app'), installerPath: undefined })
    expect(sizes.installerBytes).toEqual({ notMeasured: expect.stringContaining('installer') })
    expect(sizes.appAsarBytes).toEqual({ notMeasured: expect.stringContaining('app.asar') })
    expect(sizes.appAsarSha256).toBeNull()
  })
})

interface FakeClock {
  t: number
  now: () => number
  sleep: (ms: number) => Promise<void>
}
function clock(): FakeClock {
  const c: FakeClock = {
    t: 1_000,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.t += ms
    }
  }
  return c
}

function launchDeps(c: FakeClock, opts: { readyAfterMs?: number; cpuPerSecond?: number; alive?: boolean } = {}) {
  const { readyAfterMs = 2300, cpuPerSecond = 0.02, alive = true } = opts
  let spawnedAt = 0
  let killed = false
  return {
    killed: () => killed,
    deps: {
      now: c.now,
      sleep: c.sleep,
      spawnApp: () => {
        spawnedAt = c.t
        return { pid: 10, exited: () => !alive, kill: () => (killed = true) }
      },
      readAudit: () => (c.t - spawnedAt >= readyAfterMs ? '{"event":"app.renderer.ready"}\n' : ''),
      sample: () => ({
        wallMs: c.t,
        mainAlive: alive,
        processes: [
          { pid: 10, startedMs: 1, kind: 'main', rssBytes: 100, cpuSeconds: ((c.t - spawnedAt) / 1000) * cpuPerSecond },
          {
            pid: 11,
            startedMs: 2,
            kind: 'renderer',
            rssBytes: 300,
            cpuSeconds: ((c.t - spawnedAt) / 1000) * cpuPerSecond
          },
          { pid: 12, startedMs: 3, kind: 'gpu', rssBytes: 50, cpuSeconds: 0 }
        ]
      })
    }
  }
}

describe('measureLaunch', () => {
  it('measures cold launch from an injected clock, idle CPU over the window, RSS and helper count', async () => {
    const c = clock()
    const { deps, killed } = launchDeps(c)
    const result = await measureLaunch({
      platform: 'darwin',
      appPath: '/x/Metis.app',
      deps,
      pollMs: 100,
      settleMs: 1000,
      windowMs: 4000,
      intervalMs: 1000,
      timeoutMs: 10_000
    })
    expect(result.coldLaunchMs.value).toBeGreaterThanOrEqual(2300)
    expect(result.coldLaunchMs.value).toBeLessThan(2500)
    // two processes at 0.02 cpu-seconds per second => 4% of one core
    expect(result.idleCpuPercent.value).toBeCloseTo(4, 5)
    expect(result.residentMemoryBytes.value).toBe(450)
    expect(result.helperProcessCount.value).toBe(2)
    expect(killed()).toBe(true)
  })

  it('reports every launch value NOT_MEASURED when the renderer never signals ready', async () => {
    const c = clock()
    const { deps } = launchDeps(c, { readyAfterMs: 999_999 })
    const result = await measureLaunch({
      platform: 'darwin',
      appPath: '/x/Metis.app',
      deps,
      pollMs: 100,
      settleMs: 100,
      windowMs: 1000,
      intervalMs: 500,
      timeoutMs: 3000
    })
    for (const key of ['coldLaunchMs', 'idleCpuPercent', 'residentMemoryBytes', 'helperProcessCount']) {
      expect(result[key]).toEqual({ notMeasured: expect.stringContaining('renderer') })
    }
  })

  it('reports NOT_MEASURED when the app exits before the window ends', async () => {
    const c = clock()
    const { deps } = launchDeps(c, { alive: false })
    const result = await measureLaunch({
      platform: 'darwin',
      appPath: '/x/Metis.app',
      deps,
      pollMs: 100,
      settleMs: 100,
      windowMs: 1000,
      intervalMs: 500,
      timeoutMs: 3000
    })
    expect(result.idleCpuPercent).toEqual({ notMeasured: expect.stringContaining('exited') })
  })

  it('does not launch on win32: no headless sampler there, so everything is NOT_MEASURED with the reason', async () => {
    const c = clock()
    const { deps } = launchDeps(c)
    let spawned = false
    const result = await measureLaunch({
      platform: 'win32',
      appPath: 'C:\\x\\Metis.exe',
      deps: { ...deps, spawnApp: () => ((spawned = true), { pid: 1, exited: () => false, kill() {} }) }
    })
    expect(spawned).toBe(false)
    expect(result.coldLaunchMs).toEqual({ notMeasured: expect.stringContaining('win32') })
  })

  it('does not launch when launching is not requested', async () => {
    const result = await measureLaunch({ platform: 'darwin', appPath: '/x', deps: undefined })
    expect(result.idleCpuPercent).toEqual({ notMeasured: expect.stringContaining('--launch') })
  })
})

describe('evaluate', () => {
  const budgets = loadBudgets()
  const base = {
    installerBytes: { value: 100 },
    appAsarBytes: { value: 100 },
    coldLaunchMs: { value: 1000 },
    idleCpuPercent: { value: 1 },
    residentMemoryBytes: { value: 100 },
    helperProcessCount: { value: 2 }
  }

  it('passes when everything is within budget', () => {
    const result = evaluate(budgets, 'darwin', base)
    expect(result.verdict).toBe('PASS')
    expect(result.metrics.idleCpuPercent.status).toBe('PASS')
  })

  it('fails only on a breach of an enforced measured value', () => {
    const enforcing = structuredClone(budgets)
    enforcing.platforms.darwin.idleCpuPercent.enforced = true
    const result = evaluate(enforcing, 'darwin', { ...base, idleCpuPercent: { value: 35 } })
    expect(result.verdict).toBe('FAIL')
    expect(result.metrics.idleCpuPercent.status).toBe('FAIL')
  })

  it('keeps the shipped idle-CPU budget report-only so the known C30 gap does not turn CI red', () => {
    for (const platform of ['darwin', 'win32']) {
      expect(budgets.platforms[platform].idleCpuPercent.enforced).toBe(false)
      expect(budgets.platforms[platform].idleCpuPercent.reason).toContain('C30')
    }
    const result = evaluate(budgets, 'darwin', { ...base, idleCpuPercent: { value: 35 } })
    expect(result.verdict).toBe('PASS')
    expect(result.metrics.idleCpuPercent.status).toBe('OVER_BUDGET_REPORT_ONLY')
  })

  it('reports a breach of a non-enforced metric without failing', () => {
    const result = evaluate(budgets, 'darwin', { ...base, installerBytes: { value: 9_999_999_999 } })
    expect(result.verdict).toBe('PASS')
    expect(result.metrics.installerBytes.status).toBe('OVER_BUDGET_REPORT_ONLY')
  })

  it('never turns an unmeasured value into a pass or a fail', () => {
    const result = evaluate(budgets, 'darwin', { ...base, idleCpuPercent: { notMeasured: 'no launch' } })
    expect(result.metrics.idleCpuPercent).toMatchObject({ status: 'NOT_MEASURED', reason: 'no launch', value: null })
    expect(result.verdict).toBe('PASS')
    expect(result.notMeasured).toEqual(['idleCpuPercent'])
  })

  it('treats a missing measurement key as NOT_MEASURED', () => {
    const result = evaluate(budgets, 'darwin', {})
    expect(Object.values(result.metrics).every((m: any) => m.status === 'NOT_MEASURED')).toBe(true)
  })
})

describe('resolveBinding', () => {
  it('binds commit, run and artifact hashes from the CI environment', () => {
    const binding = resolveBinding({
      env: { GITHUB_SHA: SHA, GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '2', GITHUB_ACTIONS: 'true' },
      appAsarSha256: 'b'.repeat(64),
      installerSha256: 'c'.repeat(64)
    })
    expect(binding).toEqual({
      ok: true,
      commit: SHA,
      run: { kind: 'hosted', id: '42', attempt: '2' },
      appAsarSha256: 'b'.repeat(64),
      installerSha256: 'c'.repeat(64)
    })
  })

  it('refuses a missing or malformed commit and a missing app hash', () => {
    expect(resolveBinding({ env: {}, appAsarSha256: 'b'.repeat(64), installerSha256: null }).ok).toBe(false)
    expect(
      resolveBinding({ env: { GITHUB_SHA: 'abc' }, appAsarSha256: 'b'.repeat(64), installerSha256: null }).ok
    ).toBe(false)
    expect(resolveBinding({ env: { GITHUB_SHA: SHA }, appAsarSha256: null, installerSha256: null }).ok).toBe(false)
  })

  it('accepts an explicit commit for a local run and labels it unhosted', () => {
    const binding = resolveBinding({ env: {}, commit: SHA, appAsarSha256: 'b'.repeat(64), installerSha256: null })
    expect(binding).toMatchObject({ ok: true, commit: SHA, run: { kind: 'local' } })
  })
})

describe('buildReport', () => {
  it('carries the binding, measurements, verdict and no paths beyond leaf names', () => {
    const budgets = loadBudgets()
    const evaluation = evaluate(budgets, 'darwin', {})
    const binding = resolveBinding({ env: {}, commit: SHA, appAsarSha256: 'b'.repeat(64), installerSha256: null })
    const report = buildReport({
      platform: 'darwin',
      arch: 'arm64',
      host: 'hosted-macos',
      appPath: '/Users/runner/work/Metis.app',
      binding,
      evaluation,
      budgets
    })
    expect(report.schema).toBe(1)
    expect(report.app).toBe('Metis.app')
    expect(JSON.stringify(report)).not.toContain('/Users/runner')
    expect(report.binding.commit).toBe(SHA)
    expect(report.verdict).toBe('PASS')
    expect(report.metrics.idleCpuPercent.budget).toMatchObject({ max: 5, basis: 'PROPOSED' })
  })
})
