import { describe, expect, it } from 'vitest'
import {
  combinedReport,
  exitCodeFor,
  hasAtLeastEvent,
  launchEnv,
  observedReapedOrphan,
  parseCliArgs,
  parseMacHelperProcInfo,
  parseSidecarRegistry,
  registryHasSpawnedPid,
  summarizeProof,
  topLevelFailureReport,
  waitForSpawnedRegistry
} from './sidecar-boot-reaper.mjs'

function proof(kind: string, result: string, unblock: string | null = null) {
  return summarizeProof({
    kind,
    result,
    failures: result === 'pass' ? [] : [unblock ?? 'a failure'],
    unblock,
    timingsMs: {},
    pids: {},
    reapedReason: null,
    events: {},
    processes: { beforeKill: null, afterReaper: null }
  })
}

describe('sidecar boot reaper proof helpers', () => {
  it('waits for the spawned identity record for the exact orphan pid before hard-killing main', () => {
    const records = parseSidecarRegistry(
      [
        JSON.stringify({ kind: 'intent', name: 'llama-server', pid: 9001 }),
        'not json',
        JSON.stringify({ kind: 'spawned', name: 'llama-server', pid: 4242 }),
        JSON.stringify({ kind: 'spawned', name: 'llama-server', pid: 5151 })
      ].join('\n')
    )

    expect(registryHasSpawnedPid(records, 4242)).toBe(true)
    expect(registryHasSpawnedPid(records, 9001)).toBe(false)
    expect(registryHasSpawnedPid(records, 1111)).toBe(false)
  })

  it('keeps waiting for the spawned identity registry after the reaper bound', async () => {
    let elapsed = 0
    const result = await waitForSpawnedRegistry({
      pid: 4242,
      timeoutMs: 120_000,
      intervalMs: 1_000,
      now: () => elapsed,
      sleepFn: async (ms: number) => {
        elapsed += ms
      },
      readRegistry: () => (elapsed >= 6_000 ? [{ kind: 'spawned', name: 'llama-server', pid: 4242 }] : [])
    })

    expect(result).toEqual({ found: true, waitedMs: 6_000 })
  })

  it('can accept an orphan already reaped before the second boot audit becomes observable', () => {
    const records = [{ event: 'app.started' }, { event: 'sidecar.reaped', pid: 4242, reason: 'registry' }]

    expect(hasAtLeastEvent(records, 'app.started', 2)).toBe(false)
    expect(observedReapedOrphan(records, 4242, () => false)).toBe('registry')
    expect(observedReapedOrphan(records, 5151, () => false)).toBeNull()
    expect(observedReapedOrphan(records, 4242, () => true)).toBeNull()
  })

  it('reports the stand-in proof as the only row: it carries no model, floor override or host memory fields', () => {
    const standIn = summarizeProof({
      kind: 'stand-in-registry',
      result: 'pass',
      failures: [],
      unblock: null,
      timingsMs: { firstReady: 1, sidecarStarted: 2, reaped: 3 },
      pids: { firstMain: 10, sidecar: 11, secondMain: 12 },
      reapedReason: 'registry',
      events: { 'sidecar.reaped': 1 },
      processes: { beforeKill: {}, afterReaper: {} }
    })

    expect(Object.keys(standIn).sort()).toEqual(
      [
        'events',
        'failures',
        'kind',
        'pids',
        'processes',
        'reapedReason',
        'result',
        'schema',
        'ticket',
        'timingsMs',
        'unblock'
      ].sort()
    )
    expect(combinedReport(standIn)).toEqual({
      schema: 3,
      ticket: 'M2-0233',
      result: 'pass',
      proofs: { standIn },
      externalBlockers: []
    })
  })

  it('is a FAIL (exit 1) exactly when the stand-in proof does not pass, and never a PRECONDITION', () => {
    const passing = combinedReport(proof('stand-in-registry', 'pass'))
    expect(exitCodeFor(passing)).toBe(0)
    const failing = combinedReport(proof('stand-in-registry', 'fail'))
    expect(failing.result).toBe('fail')
    expect(exitCodeFor(failing)).toBe(1)
  })

  it('never carries the QA host-floor override into a launch, on the isolated profile, without keys', () => {
    const base = { PATH: '/usr/bin', OPENAI_API_KEY: 'k', METIS_QA_HOST_FLOOR_OVERRIDE: '1' }
    const env = launchEnv(base, '/tmp/profile')
    expect(env).toMatchObject({ ASKTOTO_USERDATA: '/tmp/profile', METIS_DISABLE_APPLE_FM: '1' })
    expect(env).not.toHaveProperty('OPENAI_API_KEY')
    expect(env).not.toHaveProperty('METIS_QA_HOST_FLOOR_OVERRIDE')
  })

  it('passes the requested supervision through to the launch env and leaves it to the build default otherwise', () => {
    expect(launchEnv(process.env, '/tmp/p', { extraEnv: { METIS_SUPERVISION: 'off' } })).toMatchObject({
      ASKTOTO_USERDATA: '/tmp/p',
      METIS_DISABLE_APPLE_FM: '1',
      METIS_SUPERVISION: 'off'
    })
    expect((launchEnv(process.env, '/tmp/p') as NodeJS.ProcessEnv).METIS_SUPERVISION).toBe(
      process.env.METIS_SUPERVISION
    )
  })

  it('preserves a stand-in argv element containing spaces exactly, the way KERN_PROCARGS2 does but a re-split ps command column cannot', () => {
    const stdout = `${JSON.stringify({
      pid: 4242,
      ppid: 1,
      pgid: 4242,
      osStartTime: '2026-01-01T00:00:00.000Z',
      exeRealpath: '/usr/local/bin/node',
      args: ['/usr/local/bin/node', '-e', 'setInterval(() => {}, 1000)']
    })}\n`

    const identity = parseMacHelperProcInfo(stdout)
    if (!identity) throw new Error('expected a parsed identity')

    expect(identity).toMatchObject({ pid: 4242, ppid: 1, pgid: 4242, exeRealpath: '/usr/local/bin/node' })
    expect(identity.args).toEqual(['/usr/local/bin/node', '-e', 'setInterval(() => {}, 1000)'])
  })

  it('reads the app and report paths from the command line and refuses any flag', () => {
    expect(parseCliArgs(['Metis.app', 'out/report.json'])).toEqual({
      target: 'Metis.app',
      reportPath: 'out/report.json'
    })
    expect(() => parseCliArgs(['Metis.app'])).toThrow(/usage/)
    expect(() => parseCliArgs(['Metis.app', 'r.json', '--require-real-llama'])).toThrow(/usage/)
  })

  it('turns an unexpected top-level harness exception into a content-free failure report', () => {
    const error = Object.assign(new Error('sensitive cleanup details should not appear'), {
      code: 'EPERM'
    })
    expect(topLevelFailureReport(error)).toEqual({
      schema: 3,
      ticket: 'M2-0233',
      result: 'fail',
      failures: ['unexpected-error:EPERM'],
      proofs: {},
      externalBlockers: []
    })
    expect(JSON.stringify(topLevelFailureReport(error))).not.toContain('sensitive cleanup details')
  })

  it('rejects proc-info output that is not JSON or is missing a required identity field', () => {
    expect(parseMacHelperProcInfo('')).toBeNull()
    expect(parseMacHelperProcInfo('not json')).toBeNull()
    expect(parseMacHelperProcInfo(JSON.stringify({ pid: 4242, osStartTime: '2026-01-01T00:00:00.000Z' }))).toBeNull()
    expect(
      parseMacHelperProcInfo(
        JSON.stringify({
          pid: 4242,
          osStartTime: '2026-01-01T00:00:00.000Z',
          exeRealpath: '/bin/x',
          args: 'not-an-array'
        })
      )
    ).toBeNull()
  })
})
