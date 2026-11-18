import { describe, expect, it, vi } from 'vitest'
import {
  createProfilePlan,
  ensureSharedFinalSigtermRow,
  exitCodeForReportResult,
  finalSigtermVerdict,
  keepWaitingForScenario,
  launchEnv,
  removeTempDir,
  reportResultForRows,
  runtimeRoleVerdict,
  scenarioEvidence,
  sharedProfileRelaunchVerdict,
  scenarioStillStarting,
  setupFailure,
  unreapedDeadRegistryCount,
  UNRELATED_FIXTURE_LIFETIME_MS
} from './hk-m.mjs'
import * as harness from './hk-m.mjs'

vi.mock('electron')

describe('HK-M temp directory cleanup', () => {
  it('requests retries and does not turn a one-off ENOTEMPTY into a failure', () => {
    const warnings: { code: string; message: string }[] = []
    let calls = 0
    const options: unknown[] = []
    const remove = (_dir: unknown, opts?: unknown) => {
      options.push(opts)
      calls += 1
      if (calls === 1) throw Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' })
    }

    expect(removeTempDir('/tmp/metis-hk-m-x', warnings, remove)).toBe(false)
    expect(removeTempDir('/tmp/metis-hk-m-x', warnings, remove)).toBe(true)
    expect(options[0]).toEqual({ recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    expect(warnings).toEqual([{ code: 'ENOTEMPTY', message: 'ENOTEMPTY: directory not empty' }])

    const rows = [{ scenario: 'idle', cycle: 1, status: 'PASS' }]
    expect(reportResultForRows(rows)).toBe('pass')
  })

  it('still reports a real survivor as a failure', () => {
    const rows = [{ scenario: 'idle', cycle: 1, status: 'FAIL', failure: 'owned_processes_survived' }]
    expect(reportResultForRows(rows)).toBe('fail')
  })
})

describe('HK-M profile modes', () => {
  it('keeps fresh mode on a per-row profile marked for immediate cleanup', () => {
    const removed: string[] = []
    let next = 0
    const plan = createProfilePlan({
      profileMode: 'fresh',
      makeProfile: () => `/tmp/profile-${++next}`,
      remove: (dir: string) => {
        removed.push(dir)
        return true
      }
    })

    const first = plan.profileForRow()
    expect(first).toEqual({ profile: '/tmp/profile-1', removeAfterRow: true })
    expect(plan.profileForRow()).toEqual({ profile: '/tmp/profile-2', removeAfterRow: true })
    expect(plan.cleanup()).toBe(false)
    expect(removed).toEqual([])
  })

  it('reuses one shared profile across rows and removes it only at the end', () => {
    const removed: string[] = []
    let next = 0
    const plan = createProfilePlan({
      profileMode: 'shared',
      makeProfile: () => `/tmp/shared-${++next}`,
      remove: (dir: string) => {
        removed.push(dir)
        return true
      }
    })

    expect(plan.profileForRow()).toEqual({ profile: '/tmp/shared-1', removeAfterRow: false })
    expect(plan.profileForRow()).toEqual({ profile: '/tmp/shared-1', removeAfterRow: false })
    expect(removed).toEqual([])
    expect(plan.cleanup()).toBe(true)
    expect(removed).toEqual(['/tmp/shared-1'])
    expect(plan.cleanup()).toBe(false)
  })
})

const modelSidecar = { pid: 101, ppid: 100, startedMs: 1001, exe: '/tmp/llama-server', role: 'llama-server' }
const renderer = { pid: 102, ppid: 100, startedMs: 1002, exe: '/tmp/Metis Helper', role: 'Metis Helper (Renderer)' }
const ffmpeg = { pid: 103, ppid: 100, startedMs: 1003, exe: '/tmp/ffmpeg', role: 'ffmpeg' }

describe('HK-M scenario list', () => {
  it('drives only idle, ffmpeg-import and registry-write', () => {
    expect([...(harness.SCENARIOS ?? [])]).toEqual(['idle', 'ffmpeg-import', 'registry-write'])
  })

  it('treats the retired model rows as unknown scenarios, and the remaining rows still pass', () => {
    for (const retired of ['model-starting', 'active-inference']) {
      expect(scenarioEvidence(retired, { records: [], registry: [], sidecars: [] })).toMatchObject({
        ok: false,
        status: 'FAIL',
        failure: 'unknown_scenario'
      })
    }
    expect(scenarioEvidence('idle', { records: [], registry: [], sidecars: [] })).toMatchObject({ ok: true })
    expect(
      scenarioEvidence('ffmpeg-import', {
        records: [{ event: 'hk-m.ffmpeg-import' }],
        registry: [],
        sidecars: [ffmpeg]
      })
    ).toMatchObject({ ok: true })
    expect(
      scenarioEvidence('registry-write', {
        records: [{ event: 'hk-m.registry-write' }],
        registry: [{ kind: 'intent', name: 'llama-server' }],
        sidecars: []
      })
    ).toMatchObject({ ok: true })
  })

  it('no longer counts model or RAM-floor evidence', () => {
    const proof = scenarioEvidence('idle', { records: [], registry: [], sidecars: [] })
    expect(Object.keys(proof.evidence.audit).sort()).toEqual(
      ['hkFfmpegImport', 'hkRegistryWrite', 'hkSetupFailed', 'sidecarSpawn'].sort()
    )
  })
})

describe('HK-M scenario evidence', () => {
  it('does not accept an ordinary Electron child as ffmpeg-import proof', () => {
    expect(scenarioEvidence('ffmpeg-import', { records: [], registry: [], sidecars: [renderer] })).toMatchObject({
      ok: false,
      status: 'BLOCKED_EXTERNAL',
      failure: 'scenario_not_triggered'
    })
  })

  it('fails ffmpeg-import when the marker is present but the ffmpeg sidecar role is absent', () => {
    expect(
      scenarioEvidence('ffmpeg-import', {
        records: [{ event: 'hk-m.ffmpeg-import' }],
        registry: [],
        sidecars: [renderer]
      })
    ).toMatchObject({ ok: false, status: 'FAIL', failure: 'expected_ffmpeg_sidecar_absent' })
  })

  it('requires the registry-write marker and registry evidence', () => {
    expect(scenarioEvidence('registry-write', { records: [], registry: [], sidecars: [] })).toMatchObject({
      ok: false,
      status: 'BLOCKED_EXTERNAL',
      failure: 'scenario_not_triggered'
    })
    expect(
      scenarioEvidence('registry-write', { records: [{ event: 'hk-m.registry-write' }], registry: [], sidecars: [] })
    ).toMatchObject({ ok: false, status: 'FAIL', failure: 'expected_registry_evidence_absent' })
  })
})

describe('HK-M report result', () => {
  it('is pass only when every live row passes', () => {
    expect(reportResultForRows([{ status: 'PASS' }, { status: 'PASS' }])).toBe('pass')
    expect(exitCodeForReportResult('pass')).toBe(0)
  })

  it('keeps blocked rows non-passing so the CI acceptance lane fails without 20/20 live proof', () => {
    const result = reportResultForRows([{ status: 'PASS' }, { status: 'BLOCKED_EXTERNAL' }])

    expect(result).toBe('blocked')
    expect(exitCodeForReportResult(result)).toBe(1)
  })

  it('fails when a row was not run, so an exhausted budget can never read as a pass', () => {
    const result = reportResultForRows([{ status: 'PASS' }, { status: 'NOT_RUN' }])

    expect(result).toBe('fail')
    expect(exitCodeForReportResult(result)).toBe(1)
  })

  it('fails when any row fails', () => {
    const result = reportResultForRows([{ status: 'PASS' }, { status: 'FAIL' }, { status: 'BLOCKED_EXTERNAL' }])

    expect(result).toBe('fail')
    expect(exitCodeForReportResult(result)).toBe(1)
  })
})

describe('HK-M relaunch runtime counts', () => {
  it('accepts no runtime, since no row starts one', () => {
    expect(runtimeRoleVerdict([renderer])).toMatchObject({ ok: true, counts: {} })
  })

  it('fails a duplicated runtime role', () => {
    const duplicate = { ...modelSidecar, pid: 201 }
    expect(runtimeRoleVerdict([modelSidecar, duplicate])).toMatchObject({
      ok: false,
      failure: 'duplicate_runtime_after_relaunch'
    })
  })
})

describe('HK-M shared-profile relaunch checks', () => {
  const main = { pid: 100, ppid: 50, startedMs: 1000, exe: '/tmp/Metis', role: 'Metis' }
  const orphan = { ...modelSidecar, pid: 404, ppid: 1 }

  it('fails a shared-profile row when an owned process is orphaned after relaunch', () => {
    expect(
      sharedProfileRelaunchVerdict({
        owned: [main, orphan],
        registry: [],
        records: [],
        table: [main, orphan],
        previousDeadRegistryCount: 0
      })
    ).toMatchObject({
      ok: false,
      failure: 'shared_profile_orphan_after_relaunch',
      evidence: { orphans: { 'llama-server': 1 } }
    })
  })

  it('fails when more than one local runtime role is alive after relaunch', () => {
    const fm = { pid: 105, ppid: 100, startedMs: 1005, exe: '/tmp/fm', role: 'fm' }
    expect(
      sharedProfileRelaunchVerdict({
        owned: [main, modelSidecar, fm],
        registry: [],
        records: [],
        table: [main, modelSidecar, fm],
        previousDeadRegistryCount: 0
      })
    ).toMatchObject({
      ok: false,
      failure: 'shared_profile_multiple_runtimes_after_relaunch',
      evidence: { runtimeTotal: 2 }
    })
  })

  it('keeps the dead registry count flat when boot reaper accounts for killed pids', () => {
    const registry = [
      { kind: 'spawned', name: 'llama-server', pid: 201 },
      { kind: 'spawned', name: 'llama-server', pid: 202 },
      { kind: 'spawned', name: 'llama-server', pid: 203 }
    ]
    const records = [
      { event: 'sidecar.reaped', pid: 201, reason: 'registry' },
      { event: 'sidecar.reap.skipped', pid: 202, reason: 'pid-not-alive' }
    ]
    const table = [{ pid: 203, ppid: 100, startedMs: 1003, exe: '/tmp/llama-server', role: 'llama-server' }]

    expect(unreapedDeadRegistryCount({ registry, records, table })).toBe(0)
    expect(
      sharedProfileRelaunchVerdict({
        owned: [main],
        registry,
        records,
        table,
        previousDeadRegistryCount: 0
      })
    ).toMatchObject({ ok: true, deadRegistry: 0, evidence: { deadRegistry: 0 } })
  })

  it('counts only dead registry entries no boot has accounted for and fails when they rise', () => {
    const registry = [
      { kind: 'spawned', name: 'llama-server', pid: 201 },
      { kind: 'spawned', name: 'llama-server', pid: 202 },
      { kind: 'spawned', name: 'llama-server', pid: 203 }
    ]
    const records = [
      { event: 'sidecar.reaped', pid: 201, reason: 'registry' },
      { event: 'sidecar.reap.skipped', pid: 202, reason: 'permission-denied' }
    ]
    const table = [{ pid: 203, ppid: 100, startedMs: 1003, exe: '/tmp/llama-server', role: 'llama-server' }]

    expect(unreapedDeadRegistryCount({ registry, records, table })).toBe(1)
    expect(
      sharedProfileRelaunchVerdict({
        owned: [main],
        registry,
        records,
        table,
        previousDeadRegistryCount: 0
      })
    ).toMatchObject({
      ok: false,
      failure: 'shared_profile_unreaped_dead_registry_entries_grew',
      evidence: { deadRegistry: 1 }
    })
  })

  it('records the dead registry count when the shared-profile relaunch is clean', () => {
    expect(
      sharedProfileRelaunchVerdict({
        owned: [main],
        registry: [{ kind: 'spawned', name: 'llama-server', pid: 201 }],
        records: [],
        table: [main],
        previousDeadRegistryCount: null
      })
    ).toMatchObject({ ok: true, deadRegistry: 1, evidence: { deadRegistry: 1, runtimeTotal: 0 } })
  })
})

describe('HK-M shared-profile final SIGTERM check', () => {
  it('passes only when the final SIGTERM launch leaves no owned survivors', () => {
    expect(finalSigtermVerdict([])).toEqual({ ok: true, survivors: {} })
    expect(finalSigtermVerdict([modelSidecar])).toEqual({
      ok: false,
      failure: 'final_sigterm_owned_processes_survived',
      survivors: { 'llama-server': 1 }
    })
  })

  it('records NOT_RUN during finalize when shared mode ends before the final SIGTERM row', () => {
    const rows = [{ scenario: 'idle', cycle: 1, status: 'PASS' }]

    expect(ensureSharedFinalSigtermRow(rows, 'shared', 'budget_exhausted')).toEqual([
      { scenario: 'idle', cycle: 1, status: 'PASS' },
      { scenario: 'final-sigterm', cycle: 0, status: 'NOT_RUN', failure: 'budget_exhausted' }
    ])
    expect(reportResultForRows(rows)).toBe('fail')
  })

  it('does not duplicate an existing final SIGTERM row or affect fresh mode', () => {
    const sharedRows = [{ scenario: 'final-sigterm', cycle: 0, status: 'FAIL', failure: 'final_sigterm_not_ready' }]
    const freshRows = [{ scenario: 'idle', cycle: 1, status: 'PASS' }]

    expect(ensureSharedFinalSigtermRow(sharedRows, 'shared', 'aborted')).toEqual(sharedRows)
    expect(ensureSharedFinalSigtermRow(freshRows, 'fresh', 'aborted')).toEqual(freshRows)
  })
})

describe('HK-M launch environment', () => {
  const baseEnv = {
    PATH: '/usr/bin',
    METIS_SUPERVISION: 'off',
    METIS_SIDECAR_SUPERVISION: '0',
    OPENAI_API_KEY: 'k'
  }

  it('shipped mode strips both supervision variables so the build default decides', () => {
    const env = launchEnv({ baseEnv, profile: '/tmp/p', scenario: 'idle', supervisionMode: 'shipped' })
    expect('METIS_SUPERVISION' in env).toBe(false)
    expect('METIS_SIDECAR_SUPERVISION' in env).toBe(false)
    expect(env).toMatchObject({
      PATH: '/usr/bin',
      ASKTOTO_USERDATA: '/tmp/p',
      METIS_DISABLE_APPLE_FM: '1',
      METIS_HK_M_SCENARIO: 'idle'
    })
    expect('OPENAI_API_KEY' in env).toBe(false)
  })

  it('forced-on mode sets METIS_SUPERVISION=on and drops the legacy variable', () => {
    const env = launchEnv({ baseEnv, profile: '/tmp/p', scenario: 'idle', supervisionMode: 'forced-on' })
    expect(env.METIS_SUPERVISION).toBe('on')
    expect('METIS_SIDECAR_SUPERVISION' in env).toBe(false)
  })
})

describe('HK-M scenario waiting', () => {
  it('keeps waiting for a missing marker, but not for other failures', () => {
    expect(scenarioStillStarting({ ok: false, status: 'BLOCKED_EXTERNAL', failure: 'scenario_not_triggered' })).toBe(
      true
    )
    expect(scenarioStillStarting({ ok: false, status: 'FAIL', failure: 'expected_model_sidecar_absent' })).toBe(false)
    expect(scenarioStillStarting({ ok: false, status: 'FAIL', failure: 'expected_ffmpeg_sidecar_absent' })).toBe(false)
    expect(scenarioStillStarting({ ok: true })).toBe(false)
  })
})

describe('HK-M setup failure', () => {
  const blocked = { ok: false, status: 'BLOCKED_EXTERNAL', failure: 'scenario_not_triggered' }
  const refused = [
    { event: 'app.renderer.ready' },
    { event: 'hk-m.setup-failed', row: 'ffmpeg-import', error: 'DecoderMissingError' }
  ]

  it('ends a waiting row as soon as the app reports its setup failed, naming only the Error class', () => {
    expect(setupFailure(refused)).toBe('setup_failed:DecoderMissingError')
    expect(keepWaitingForScenario(blocked, refused)).toBe(false)
    expect(keepWaitingForScenario(blocked, [{ event: 'app.renderer.ready' }])).toBe(true)
  })

  it('never copies anything but an identifier into the failure', () => {
    expect(setupFailure([{ event: 'hk-m.setup-failed', error: '/private/tmp/clip.wav missing' }])).toBe(
      'setup_failed:Error'
    )
    expect(setupFailure([{ event: 'hk-m.setup-failed' }])).toBe('setup_failed:Error')
    expect(setupFailure([{ event: 'hk-m.registry-write' }])).toBeNull()
  })

  it('does not end a row whose proof already holds', () => {
    expect(keepWaitingForScenario({ ok: true }, refused)).toBe(false)
    expect(scenarioStillStarting({ ok: true })).toBe(false)
  })

  it('counts the setup failure per row', () => {
    const proof = scenarioEvidence('ffmpeg-import', { records: refused, registry: [], sidecars: [renderer] })
    expect(proof.evidence.audit).toMatchObject({ hkSetupFailed: 1 })
  })

  it('points a missing-marker row at the setup failure record', () => {
    const proof = scenarioEvidence('ffmpeg-import', { records: [], registry: [], sidecars: [] })
    expect(proof.status).toBe('BLOCKED_EXTERNAL')
    expect(proof.unblock).toMatch(/ffmpeg/)
  })
})

describe('HK-M same-name fixture', () => {
  // Cause of the slow-row failures: the reaper matches by exe realpath and registry identity, never by name, so the
  // fixture (a temp copy of sleep) was not killed by the app; its former 60 s lifetime expired during a slow row.
  it('outlives the ready wait, the scenario wait and the survivor bound', () => {
    expect(UNRELATED_FIXTURE_LIFETIME_MS).toBeGreaterThan(150_000 + 240_000 + 5_000)
  })
})
