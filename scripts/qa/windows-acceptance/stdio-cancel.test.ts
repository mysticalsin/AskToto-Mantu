import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('../../../src/main/logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

import { STATUS } from './lib.mjs'
import { WINDOWS_LINKS_SCRIPT } from '../../../src/main/infra/process/descendant-tracker'
import { LISTING_SCRIPT, cancelPart, hardKillPart, newSince } from './stdio-cancel.mjs'
import { oneDriveEnv, samePath, simulationPart } from './onedrive-sim.mjs'

const good = {
  verify: 'ok',
  listedTools: ['hold'],
  inFlight: true,
  pingCaptured: true,
  pidsReported: 4,
  aliveBeforeCancel: 4,
  callSettled: 'rejected',
  allGoneAfterCancel: true,
  survivors: 0
}

describe('cancelPart', () => {
  it('passes only on a complete measurement', () => {
    expect(cancelPart(good).status).toBe(STATUS.PASS)
  })
  it('fails when anything survives, the call did not reject or the observation is missing', () => {
    expect(cancelPart({ ...good, allGoneAfterCancel: false, survivors: 2 }).status).toBe(STATUS.FAIL)
    expect(cancelPart({ ...good, callSettled: 'pending' }).status).toBe(STATUS.FAIL)
    expect(cancelPart({ ...good, aliveBeforeCancel: 1 }).status).toBe(STATUS.FAIL)
    expect(cancelPart({ ...good, verify: 'untrusted_acl' }).status).toBe(STATUS.FAIL)
    expect(cancelPart({ ...good, inFlight: false }).status).toBe(STATUS.FAIL)
    expect(cancelPart({ error: 'Error' }).status).toBe(STATUS.FAIL)
    expect(cancelPart(null).status).toBe(STATUS.FAIL)
  })
})

describe('hardKillPart', () => {
  const ready = { ready: true, inFlight: true, pingCaptured: true, pingRegistered: true }
  const reap = { reaped: ['custom-mcp-stdio-descendant'], skipped: [] }
  it('passes only when nothing is alive after the reap, and still names what survived before it', () => {
    const part = hardKillPart(ready, ['ping'], [], {}, reap)
    expect(part.status).toBe(STATUS.PASS)
    expect(part.summary).toMatch(/before the reap 1 recorded process\(es\) survived .*ping/)
  })
  it('fails on anything alive after the reap, an unregistered grandchild, a missing reap result or missing setup', () => {
    expect(hardKillPart(ready, ['ping'], ['ping'], {}, reap).status).toBe(STATUS.FAIL)
    expect(hardKillPart(ready, [], [], { 'ping.exe': 1 }, reap).status).toBe(STATUS.FAIL)
    expect(hardKillPart({ ...ready, pingRegistered: false }, [], [], {}, reap).status).toBe(STATUS.FAIL)
    expect(hardKillPart(ready, [], [], {}, null).status).toBe(STATUS.FAIL)
    expect(hardKillPart({ ...ready, inFlight: false }, [], [], {}, reap).status).toBe(STATUS.FAIL)
    expect(hardKillPart({ ...ready, pingCaptured: false }, [], [], {}, reap).status).toBe(STATUS.FAIL)
    expect(hardKillPart(null, [], [], {}, reap).status).toBe(STATUS.FAIL)
  })
})

describe('newSince', () => {
  it('counts only pids absent from the baseline', () => {
    expect(newSince({ 'node.exe': [1, 2] }, { 'node.exe': [1, 2, 3], 'cmd.exe': [9] })).toEqual({
      'node.exe': 1,
      'cmd.exe': 1
    })
  })
})

describe('simulated OneDrive redirection', () => {
  const run = (result: string, extra = {}) => ({ verdict: { result, failures: ['x'], blockedReason: 'b', ...extra } })
  it('compares Windows paths case- and separator-insensitively', () => {
    expect(
      samePath('C:\\Users\\A B\\OneDrive - Metis QA\\Documents\\', 'c:/users/a b/onedrive - metis qa/documents')
    ).toBe(true)
    expect(samePath('', '')).toBe(false)
  })
  it('sets the three OneDrive variables', () => {
    expect(oneDriveEnv('C:\\r')).toEqual({ OneDrive: 'C:\\r', OneDriveCommercial: 'C:\\r', OneDriveConsumer: 'C:\\r' })
  })
  it('always labels the row SIMULATED and passes only on a clean run that resolved the redirect', () => {
    const redirected = 'C:\\u\\OneDrive - Metis QA\\Documents'
    const pass = simulationPart({ run: run('pass'), redirected, resolved: { documents: redirected } })
    expect(pass.status).toBe(STATUS.PASS)
    expect(pass.summary).toMatch(/^SIMULATED/)
    expect(simulationPart({ run: run('pass'), redirected, resolved: { documents: 'C:\\u\\Documents' } }).status).toBe(
      STATUS.FAIL
    )
    expect(simulationPart({ run: run('fail'), redirected, resolved: undefined }).status).toBe(STATUS.FAIL)
    expect(simulationPart({ run: run('blocked'), redirected, resolved: undefined }).status).toBe(STATUS.BLOCKED)
  })
})

describe('listing cost probe', () => {
  it('measures the exact script the app runs', () => {
    expect(LISTING_SCRIPT).toBe(WINDOWS_LINKS_SCRIPT)
  })
})
