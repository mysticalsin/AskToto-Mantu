import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readModuleSource } from '../test-helpers/module-source'

/**
 * Source-contract test for LOCAL-ONLY native crash capture (same structural-proof pattern as
 * local-routing.test.ts). A native Chromium CHECK crash has no app frames, so nothing else in the
 * process can observe it — crashReporter.start must run at module scope (before app ready) and must
 * never enable uploads (zero-telemetry design).
 */
describe('native crash capture (local-only)', () => {
  const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')

  it('starts the crash reporter with uploads disabled', () => {
    expect(source).toMatch(/crashReporter\.start\(\{ uploadToServer: false \}\)/)
  })

  it('never configures a submit URL (nothing may leave the device)', () => {
    expect(source).not.toMatch(/submitURL/)
  })

  it('runs before app ready (module scope, ahead of the first appendSwitch)', () => {
    const start = source.indexOf('crashReporter.start')
    const firstSwitch = source.indexOf("appendSwitch('disable-renderer-backgrounding')")
    expect(start).toBeGreaterThan(-1)
    expect(start).toBeLessThan(firstSwitch)
  })

  it('refuses unwanted launch switches before app ready and before it adds its own', () => {
    const guard = source.indexOf('guardLaunch(app)')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(source.indexOf("appendSwitch('disable-renderer-backgrounding')"))
    // The call is formatted over two lines; a missing one must fail, not compare against -1.
    const ready = source.search(/\bapp\s*\.whenReady\(\)/)
    expect(ready).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(ready)
  })
})

describe('crash-*.log filenames are deduped and the prune regex stays in sync', () => {
  const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')

  it('persistCrash appends a monotonic per-process counter to the timestamp', () => {
    expect(source).toMatch(/`crash-\$\{Date\.now\(\)\}-\$\{crashSeq\+\+\}\.log`/)
  })

  it('the startup prune filter matches the crash-<ts>-<seq>.log shape', () => {
    // The prune moved out of index.ts (D10-13) so it can also run after each persisted crash; its filter
    // must still match the `crash-${Date.now()}-${crashSeq++}.log` names persistCrash writes.
    const prune = readModuleSource(__dirname, './crash-log-prune').text
    expect(prune).toMatch(/const CRASH_LOG = \/\^crash-\(\\d\+\)-\(\\d\+\)\\\.log\$\//)
  })
})
