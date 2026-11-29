import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { fileTiming, repoPath } from './vitest-timing-reporter.mjs'
import { compareBundles, compareLane, timingRegression } from './test-timings.mjs'

describe('timing ratchet', () => {
  it('allows a file under 2x', () => {
    expect(timingRegression(30_000, 59_000)).toBeNull()
  })

  it('allows a 2x growth that is not also 5s', () => {
    expect(timingRegression(1_000, 2_100)).toBeNull()
  })

  it('fails a file that is both 2x and more than 5s slower', () => {
    expect(timingRegression(30_000, 70_000)).toMatchObject({ baselineMs: 30_000, actualMs: 70_000 })
  })

  it('allows a Windows-sized spike under the wider Windows rule and still fails a 3x and +15s file', () => {
    const windows = { factor: 3, extraMs: 15_000 }
    expect(timingRegression(19_070, 43_507, windows)).toBeNull()
    expect(timingRegression(10_000, 31_000, windows)).toMatchObject({ baselineMs: 10_000, actualMs: 31_000 })
  })

  it('ignores a file that disappeared and a file that is new', () => {
    const result = compareLane(
      { 'slow.test.ts': 30_000, 'gone.test.ts': 80_000 },
      { 'slow.test.ts': 31_000, 'new.test.ts': 90_000 }
    )
    expect(result.regressions).toEqual([])
    expect(result.recordedNothing).toBe(false)
  })

  it('fails closed when the reporter wrote zeros for a real suite', () => {
    const baseline: Record<string, number> = {}
    const actual: Record<string, number> = {}
    for (let i = 0; i < 12; i += 1) {
      baseline[`f${i}.test.ts`] = 2_000
      actual[`f${i}.test.ts`] = 0
    }
    expect(compareLane(baseline, actual).recordedNothing).toBe(true)
  })

  it('fails a bundle that more than doubles and a bundle that was not recorded', () => {
    expect(
      compareBundles(
        { mainBytes: 100, preloadBytes: 10, rendererBytes: 50 },
        { mainBytes: 250, preloadBytes: 0, rendererBytes: 60 }
      )
    ).toEqual(['mainBytes 250 exceeds 2x baseline 100', 'preloadBytes was not recorded'])
  })
})

describe('timing reporter file records', () => {
  it('reads task.result.duration, the number the default reporter prints', () => {
    const timing = fileTiming({
      task: {
        filepath: join(process.cwd(), 'src', 'example.test.ts'),
        result: { duration: 1234.4 },
        diagnostic: () => ({ duration: 9 })
      }
    })
    expect(timing).toEqual({ path: 'src/example.test.ts', durationMs: 1234 })
  })

  it('falls back to the test-result span when diagnostic() is absent', () => {
    const timing = fileTiming({
      task: {
        filepath: join(process.cwd(), 'src', 'span.test.ts'),
        tasks: [
          { type: 'test', name: 'a', result: { startTime: 1_000, duration: 400 } },
          { type: 'test', name: 'b', result: { startTime: 1_500, duration: 250 } }
        ]
      }
    })
    expect(timing.durationMs).toBe(750)
  })

  it('keeps an external path when it cannot be made repo-relative', () => {
    expect(repoPath('')).toBe('')
  })
})

describe('plan baseline', () => {
  const baseline = JSON.parse(
    readFileSync(fileURLToPath(new URL('./test-timings-baseline.json', import.meta.url)), 'utf8')
  ) as {
    sourceRun: string
    headSha: string
    lanes: Record<string, { root: { wallMs: number; fileCount: number } }>
  }

  it('is the plan run, within 10% of the published suite walls', () => {
    expect(baseline.sourceRun).toBe('40902263066')
    expect(baseline.headSha).toBe('dfc11bc67adf2526253d15e7cd7d790185ff436f')
    expect(baseline.lanes.Linux.root.wallMs).toBeGreaterThan(462_600 * 0.9)
    expect(baseline.lanes.Linux.root.wallMs).toBeLessThan(462_600 * 1.1)
    expect(baseline.lanes.macOS.root.wallMs).toBeGreaterThan(626_800 * 0.9)
    expect(baseline.lanes.macOS.root.wallMs).toBeLessThan(626_800 * 1.1)
    expect(baseline.lanes.Windows.root.wallMs).toBeGreaterThan(758_900 * 0.9)
    expect(baseline.lanes.Windows.root.wallMs).toBeLessThan(758_900 * 1.1)
    expect(baseline.lanes.Linux.root.fileCount).toBeGreaterThan(1600)
  })
})

describe('bundle writer', () => {
  it('sums files under out/main, out/preload and out/renderer', async () => {
    const { bundleSizes } = await import('./test-timings.mjs')
    const root = mkdtempSync(join(tmpdir(), 'metis-bundles-'))
    try {
      const { mkdirSync } = await import('node:fs')
      mkdirSync(join(root, 'main'), { recursive: true })
      mkdirSync(join(root, 'preload'), { recursive: true })
      mkdirSync(join(root, 'renderer', 'assets'), { recursive: true })
      writeFileSync(join(root, 'main', 'index.js'), 'abcd')
      writeFileSync(join(root, 'preload', 'index.js'), 'ab')
      writeFileSync(join(root, 'renderer', 'assets', 'app.js'), 'abcdef')
      expect(bundleSizes(root)).toEqual({ schema: 1, mainBytes: 4, preloadBytes: 2, rendererBytes: 6 })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
