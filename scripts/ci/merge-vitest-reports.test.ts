import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mergeShardReports, normalizeRepoRelativeTestPath } from './merge-vitest-reports.mjs'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeShard(files: Array<{ name: string; status: 'passed' | 'failed'; statuses: string[] }>) {
  let passed = 0
  let failed = 0
  let pending = 0
  let todo = 0
  let passedSuites = 0
  let failedSuites = 0
  for (const file of files) {
    if (file.status === 'failed') failedSuites += 1
    else passedSuites += 1
    for (const status of file.statuses) {
      if (status === 'passed') passed += 1
      else if (status === 'failed') failed += 1
      else if (status === 'skipped' || status === 'pending') pending += 1
      else if (status === 'todo') todo += 1
    }
  }
  return {
    numTotalTestSuites: files.length,
    numPassedTestSuites: passedSuites,
    numFailedTestSuites: failedSuites,
    numPendingTestSuites: 0,
    numTotalTests: passed + failed + pending + todo,
    numPassedTests: passed,
    numFailedTests: failed,
    numPendingTests: pending,
    numTodoTests: todo,
    startTime: 1_700_000_000_000,
    success: failedSuites === 0 && failed === 0,
    testResults: files.map((file) => ({
      name: file.name,
      status: file.status,
      assertionResults: file.statuses.map((status, idx) => ({
        ancestorTitles: ['suite'],
        title: `case ${idx}`,
        fullName: `suite case ${idx}`,
        status
      }))
    }))
  }
}

describe('merge-vitest-reports', () => {
  it('merges shards, rebases Windows and macOS paths to workspace, and reconciles totals', () => {
    const workspace = join(tmpdir(), 'merged-workspace')
    const shard1 = makeShard([
      {
        name: 'D:\\a\\AskToto-Mantu\\AskToto-Mantu\\src\\main\\z.test.ts',
        status: 'passed',
        statuses: ['passed', 'skipped']
      }
    ])
    const shard2 = makeShard([
      {
        name: '/Users/runner/work/AskToto-Mantu/AskToto-Mantu/scripts/a.test.ts',
        status: 'passed',
        statuses: ['passed', 'passed']
      }
    ])

    const merged = mergeShardReports([shard1, shard2], { expectedShards: 2, workspace })
    expect(merged.success).toBe(true)
    expect(merged.numTotalTestSuites).toBe(2)
    expect(merged.numPassedTestSuites).toBe(2)
    expect(merged.numTotalTests).toBe(4)
    expect(merged.numPassedTests).toBe(3)
    expect(merged.numPendingTests).toBe(1)
    expect(merged.testResults.map((r) => r.name)).toEqual([
      join(workspace, 'scripts', 'a.test.ts'),
      join(workspace, 'src', 'main', 'z.test.ts')
    ])
  })

  it('refuses missing shards, duplicate test files, and path traversal', () => {
    const workspace = join(tmpdir(), 'merged-workspace')
    const shard = makeShard([{ name: '/repo/src/main/dup.test.ts', status: 'passed', statuses: ['passed'] }])
    expect(() => mergeShardReports([shard], { expectedShards: 2, workspace })).toThrow(/Expected 2/)
    expect(() => mergeShardReports([shard, shard], { expectedShards: 2, workspace })).toThrow(/Duplicate test file/)
    expect(() => normalizeRepoRelativeTestPath('/repo/src/../secrets/a.test.ts')).toThrow(/traversal/)
    expect(() => normalizeRepoRelativeTestPath('/tmp/outside.test.ts')).toThrow(/outside allowed/)
  })

  it('preserves failed shard outcome while still emitting complete merged counts', () => {
    const workspace = join(tmpdir(), 'merged-workspace')
    const okShard = makeShard([{ name: '/repo/src/a.test.ts', status: 'passed', statuses: ['passed'] }])
    const failShard = makeShard([{ name: '/repo/src/b.test.ts', status: 'failed', statuses: ['failed'] }])
    const merged = mergeShardReports([okShard, failShard], { expectedShards: 2, workspace })
    expect(merged.success).toBe(false)
    expect(merged.numFailedTestSuites).toBe(1)
    expect(merged.numFailedTests).toBe(1)
    expect(merged.numTotalTests).toBe(2)
  })
})

describe('check-skipped-tests --platform override', () => {
  const script = join(__dirname, '..', 'check-skipped-tests.mjs')

  it('rejects --platform without a supplied report or with an unknown platform', () => {
    const noReport = spawnSync(process.execPath, [script, '--platform=win32'], { encoding: 'utf8' })
    expect(noReport.status).toBe(1)
    expect(noReport.stderr).toContain('[report:arguments]')

    const dir = mkdtempSync(join(tmpdir(), 'metis-skips-platform-'))
    tempDirs.push(dir)
    const reportPath = join(dir, 'report.json')
    const sample = makeShard([{ name: '/r/src/a.test.ts', status: 'passed', statuses: ['passed'] }])
    writeFileSync(reportPath, JSON.stringify(sample))
    const bogus = spawnSync(process.execPath, [script, '--platform=solaris', reportPath], { encoding: 'utf8' })
    expect(bogus.status).toBe(1)
    expect(bogus.stderr).toContain('no declared skip baseline for platform solaris')
  })
})

describe('merge-vitest-reports --shard-dir rerun-failed selection', () => {
  const mergeScript = join(__dirname, 'merge-vitest-reports.mjs')

  function writeArtifact(
    shardDir: string,
    runId: string,
    attempt: number,
    os: string,
    shard: number,
    report: ReturnType<typeof makeShard>
  ): void {
    const dir = join(shardDir, `metis-ci-shard-report-${runId}-${attempt}-${os}-${shard}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `metis-ci-shard-${os}-${shard}.json`), JSON.stringify(report))
  }

  it('merges passed shards from attempt 1 with re-run failed shards from attempt 2', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-rerun-merge-'))
    tempDirs.push(root)
    const shardDir = join(root, 'shard-reports')
    const outPath = join(root, 'merged.json')
    const workspace = join(root, 'ws')

    writeArtifact(
      shardDir,
      '42',
      1,
      'windows-latest',
      1,
      makeShard([{ name: 'D:\\a\\repo\\src\\a.test.ts', status: 'passed', statuses: ['passed'] }])
    )
    writeArtifact(
      shardDir,
      '42',
      1,
      'windows-latest',
      2,
      makeShard([{ name: 'D:\\a\\repo\\src\\b.test.ts', status: 'failed', statuses: ['failed'] }])
    )
    writeArtifact(
      shardDir,
      '42',
      2,
      'windows-latest',
      2,
      makeShard([{ name: 'D:\\a\\repo\\src\\b.test.ts', status: 'passed', statuses: ['passed'] }])
    )
    // Future attempt and foreign run artifacts must be ignored.
    writeArtifact(
      shardDir,
      '42',
      3,
      'windows-latest',
      1,
      makeShard([{ name: 'D:\\a\\repo\\src\\a.test.ts', status: 'failed', statuses: ['failed'] }])
    )
    writeArtifact(
      shardDir,
      '99',
      2,
      'windows-latest',
      1,
      makeShard([{ name: 'D:\\a\\repo\\src\\a.test.ts', status: 'failed', statuses: ['failed'] }])
    )

    const res = spawnSync(
      process.execPath,
      [
        mergeScript,
        '--expected',
        '2',
        '--workspace',
        workspace,
        '--out',
        outPath,
        '--shard-dir',
        shardDir,
        '--run-id',
        '42',
        '--max-attempt',
        '2',
        '--os',
        'windows-latest'
      ],
      { encoding: 'utf8' }
    )
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toContain('merged 2 shards -> 2 files, 2 tests (success=true)')
  })

  it('fails closed when any expected shard is missing across attempts <= maxAttempt', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-rerun-missing-'))
    tempDirs.push(root)
    const shardDir = join(root, 'shard-reports')
    const outPath = join(root, 'merged.json')

    writeArtifact(
      shardDir,
      '42',
      2,
      'windows-latest',
      2,
      makeShard([{ name: 'D:\\a\\repo\\src\\b.test.ts', status: 'passed', statuses: ['passed'] }])
    )

    const res = spawnSync(
      process.execPath,
      [
        mergeScript,
        '--expected',
        '2',
        '--workspace',
        root,
        '--out',
        outPath,
        '--shard-dir',
        shardDir,
        '--run-id',
        '42',
        '--max-attempt',
        '2',
        '--os',
        'windows-latest'
      ],
      { encoding: 'utf8' }
    )
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('missing shard')
  })
})
