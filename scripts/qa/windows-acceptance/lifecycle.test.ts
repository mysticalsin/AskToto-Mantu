import { describe, expect, it } from 'vitest'
import {
  baselineKeys,
  buildAppEnv,
  deepPath,
  earlyExitEvidence,
  findStrays,
  lifecycleEvidence,
  lifecycleVerdict
} from './lifecycle.mjs'
import { buildUserEnv, isHostileName, parseLauncherOutput } from './users.mjs'

const proc = (pid: number, ppid: number, startedMs: number, role: string) => ({
  pid,
  ppid,
  startedMs,
  exe: `C:\\x\\${role}`,
  role
})

const base = () => ({
  runAs: 'runner-user',
  installRootBusy: false,
  launched: true,
  launchFailed: false,
  launchBlocked: null as string | null,
  readyMs: 4000,
  exitedEarly: false,
  ownedAtQuit: [proc(1, 0, 1, 'Metis.exe'), proc(2, 1, 2, 'Metis.exe (renderer)')],
  quitRequested: true,
  quitDelivered: true,
  quitMs: 900,
  exited: true,
  exitCode: 0 as number | null | undefined,
  survivors: [] as unknown[],
  survivorsGoneMs: 0,
  strays: [] as unknown[],
  audit: [{ event: 'app.renderer.ready' }, { event: 'app.shutdown.clean' }],
  marker: true,
  hook: null as null | { ok: boolean },
  error: false
})

describe('lifecycleVerdict', () => {
  it('passes a clean lifecycle', () => {
    expect(lifecycleVerdict(base())).toEqual({ result: 'pass', failures: [] })
  })
  it('is blocked, not failed, when the runner cannot start a process as another user', () => {
    expect(
      lifecycleVerdict({
        ...base(),
        launchBlocked: 'refused (Win32Exception:1326)'
      })
    ).toEqual({
      result: 'blocked',
      failures: [],
      blockedReason: 'refused (Win32Exception:1326)'
    })
  })
  it('names each defect with one code', () => {
    const failures = (patch: object) => lifecycleVerdict({ ...base(), ...patch }).failures
    expect(failures({ readyMs: null })).toContain('renderer_not_ready')
    expect(failures({ audit: [{ event: 'app.crash' }] })).toContain('app_reported_crash')
    expect(failures({ exited: false })).toContain('quit_timeout')
    expect(failures({ exitCode: 3 })).toContain('exit_not_clean')
    expect(failures({ exitCode: undefined })).not.toContain('exit_not_clean')
    expect(failures({ marker: false })).toContain('shutdown_not_recorded')
    expect(failures({ survivors: [proc(9, 1, 3, 'Metis.exe')] })).toContain('owned_survivors')
    expect(failures({ strays: [proc(9, 1, 3, 'node.exe')] })).toContain('stray_processes')
    expect(failures({ ownedAtQuit: [proc(1, 0, 1, 'Metis.exe')] })).toContain('census_vacuous')
    expect(failures({ hook: { ok: false } })).toContain('hook_failed')
  })
  it('keeps the evidence to counts and codes', () => {
    const evidence = lifecycleEvidence(base(), {
      result: 'pass',
      failures: []
    })
    expect(evidence.ownedAtQuit).toEqual({
      'Metis.exe': 1,
      'Metis.exe (renderer)': 1
    })
    expect(JSON.stringify(evidence)).not.toContain('C:\\')
  })
})

describe('findStrays', () => {
  const before = [proc(100, 4, 10, 'explorer.exe'), proc(200, 4, 20, 'node.exe')]
  it('flags a new node.exe or cmd.exe whose parent is gone, and ignores what existed before', () => {
    const table = [
      ...before,
      proc(300, 999, 50, 'node.exe'),
      proc(301, 999, 51, 'cmd.exe'),
      proc(302, 999, 52, 'conhost.exe')
    ]
    const strays = findStrays(baselineKeys(before), table, {
      harnessPid: 50000
    })
    expect(strays.map((s: { pid: number }) => s.pid)).toEqual([300, 301])
  })
  it('does not blame the harness for its own descendants', () => {
    const table = [
      ...before,
      proc(50000, 4, 30, 'node.exe'),
      proc(400, 50000, 40, 'node.exe'),
      proc(401, 400, 41, 'cmd.exe')
    ]
    expect(findStrays(baselineKeys(before), table, { harnessPid: 50000 })).toEqual([])
  })
  it('identifies by pid and start time, so a recycled pid is a new process', () => {
    const table = [proc(200, 4, 999, 'node.exe')]
    expect(findStrays(baselineKeys(before), table, { harnessPid: 1 })).toHaveLength(1)
  })
})

describe('buildAppEnv', () => {
  it('pins the profile and drops credential-looking variables and the in-run password', () => {
    const env = buildAppEnv(
      {
        PATH: 'p',
        OPENAI_API_KEY: 'k',
        ACC_PW: 'pw',
        GITHUB_TOKEN: 't',
        MY_SECRET: 's'
      },
      'C:\\ud'
    )
    expect(env).toMatchObject({ PATH: 'p', ASKTOTO_USERDATA: 'C:\\ud' })
    expect(Object.keys(env)).not.toEqual(
      expect.arrayContaining(['OPENAI_API_KEY', 'ACC_PW', 'GITHUB_TOKEN', 'MY_SECRET'])
    )
  })
})

describe('deepPath', () => {
  it('builds a path longer than the Windows MAX_PATH', () => {
    const dir = deepPath('C:\\acc-lp\\mode0', 290)
    expect(dir.length).toBeGreaterThan(290)
    expect(dir.startsWith('C:\\acc-lp\\mode0\\')).toBe(true)
  })
})

describe('users helpers', () => {
  it('recognises the hostile name shape', () => {
    expect(isHostileName('Metis Q&A User')).toBe(true)
    expect(isHostileName('MetisQAUser')).toBe(false)
    expect(isHostileName('Metis QA User')).toBe(false)
  })
  it('points a user environment at its own profile and drops secrets', () => {
    const env = buildUserEnv(
      { SystemRoot: 'C:\\Windows', ACC_PW: 'x', PATH: 'p', GH_TOKEN: 't' },
      'Metis Q&A User',
      'C:\\Users\\Metis Q&A User'
    )
    expect(env).toMatchObject({
      SystemRoot: 'C:\\Windows',
      USERNAME: 'Metis Q&A User',
      USERPROFILE: 'C:\\Users\\Metis Q&A User',
      APPDATA: 'C:\\Users\\Metis Q&A User\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\Metis Q&A User\\AppData\\Local',
      TEMP: 'C:\\Users\\Metis Q&A User\\AppData\\Local\\Temp',
      HOMEDRIVE: 'C:',
      HOMEPATH: '\\Users\\Metis Q&A User'
    })
    expect(env).not.toHaveProperty('ACC_PW')
    expect(env).not.toHaveProperty('GH_TOKEN')
  })
  it('parses the launcher line and treats anything else as a failure', () => {
    expect(parseLauncherOutput('noise\n{"ok":true,"pid":42}\n')).toEqual({
      ok: true,
      pid: 42
    })
    expect(parseLauncherOutput('{"ok":false,"stage":"start","type":"Win32Exception","code":1326}')).toEqual({
      ok: false,
      stage: 'start',
      type: 'Win32Exception',
      code: 1326
    })
    expect(parseLauncherOutput('')).toMatchObject({
      ok: false,
      stage: 'launcher'
    })
    expect(parseLauncherOutput('{bad')).toMatchObject({
      ok: false,
      type: 'BadOutput'
    })
  })
})

describe('driven app evidence', () => {
  it('records that the driven app was an inspectable copy, with no path', () => {
    const obs = {
      ...base(),
      drivenApp: {
        prepared: true,
        mode: 'inspectable copy, 1 fuse byte',
        changedBytes: 1,
        placement: 'runner temp folder',
        drivenPathLength: 60,
        shippedPathLength: 40,
        copyRemoved: true
      }
    }
    const evidence = lifecycleEvidence(obs, { result: 'pass', failures: [] })
    expect(evidence.drivenApp).toMatchObject({ mode: 'inspectable copy, 1 fuse byte', changedBytes: 1 })
    expect(JSON.stringify(evidence)).not.toContain('C:\\')
  })
})

describe('earlyExitEvidence', () => {
  it('keeps codes, a lifetime and the audit event names the app wrote, nothing else', () => {
    expect(
      earlyExitEvidence({
        aliveMs: 4321.6,
        exitCode: 3221225477,
        spawnErrorCode: undefined,
        audit: [{ event: 'app.start' }, { event: 'app.start' }, { event: 'C:\\Users\\x\\secret' }, { nope: 1 }, null]
      })
    ).toEqual({ aliveMs: 4322, exitCode: 3221225477, spawnErrorCode: null, auditEvents: ['app.start'] })
  })

  it('records a spawn error code and no exit code for a process that never started', () => {
    expect(earlyExitEvidence({ aliveMs: 12, exitCode: null, spawnErrorCode: 'EACCES', audit: [] })).toEqual({
      aliveMs: 12,
      exitCode: null,
      spawnErrorCode: 'EACCES',
      auditEvents: []
    })
    expect(
      earlyExitEvidence({ aliveMs: NaN, exitCode: 'x', spawnErrorCode: 'has spaces and a path C:\\x', audit: 7 })
    ).toEqual({
      aliveMs: null,
      exitCode: null,
      spawnErrorCode: null,
      auditEvents: []
    })
  })

  it('reaches the lifecycle evidence only when an early exit was observed', () => {
    const obs = { ...base(), earlyExit: null as unknown, drivenApp: null }
    const verdict = lifecycleVerdict(obs)
    expect('earlyExit' in lifecycleEvidence(obs, verdict)).toBe(false)
    const early = {
      ...obs,
      exitedEarly: true,
      earlyExit: { aliveMs: 1, exitCode: 1, spawnErrorCode: null, auditEvents: [] }
    }
    expect(lifecycleEvidence(early, lifecycleVerdict(early)).earlyExit).toEqual(early.earlyExit)
  })
})
