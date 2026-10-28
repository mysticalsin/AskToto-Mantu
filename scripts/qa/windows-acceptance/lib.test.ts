import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CHECK_IDS,
  NOT_COVERED,
  coveredFor,
  isWindows11Client,
  LEG,
  installerShaPart,
  legFromEnv,
  notCoveredFor,
  STATUS,
  assembleReport,
  errorCode,
  gateExitCode,
  generatePassword,
  isLaunchBlocking,
  makeRecord,
  readRecords,
  recordPath,
  runCheck,
  runnerFacts,
  scrubValue,
  summaryMarkdown,
  worstStatus
} from './lib.mjs'

const dirs: string[] = []
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'win-acc-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('worstStatus', () => {
  it('ranks FAIL over BLOCKED over PASS', () => {
    expect(worstStatus(['PASS', 'PASS'])).toBe('PASS')
    expect(worstStatus(['PASS', 'BLOCKED'])).toBe('BLOCKED')
    expect(worstStatus(['BLOCKED', 'FAIL', 'PASS'])).toBe('FAIL')
  })
  it('treats nothing proven or an unknown status as not a pass', () => {
    expect(worstStatus([])).toBe('BLOCKED')
    expect(worstStatus(['PASS', 'MAYBE'])).toBe('FAIL')
  })
})

describe('makeRecord', () => {
  it('derives the status from its parts and flattens the summary', () => {
    const record = makeRecord({
      id: 'defender',
      summary: 'two\nlines   here',
      parts: [
        { id: 'a', status: 'PASS', summary: 'ok' },
        { id: 'b', status: 'BLOCKED', summary: 'seam' }
      ],
      forbidden: []
    })
    expect(record.status).toBe('BLOCKED')
    expect(record.summary).toBe('two lines here')
  })
  it('rejects an unknown check id or status', () => {
    expect(() => makeRecord({ id: 'nope', status: 'PASS', summary: 'x', forbidden: [] })).toThrow()
    expect(() =>
      makeRecord({
        id: 'defender',
        status: 'GREEN',
        summary: 'x',
        forbidden: []
      })
    ).toThrow()
  })
  it('removes the password and the runner user name from every string, keys included', () => {
    const record = makeRecord({
      id: 'hostile-profile',
      status: 'PASS',
      summary: 'ran as runneradmin with Aa1!secretvalue',
      evidence: {
        'path-for-runneradmin': ['C:\\Users\\runneradmin\\x', { note: 'Aa1!secretvalue' }]
      },
      forbidden: ['Aa1!secretvalue', 'runneradmin']
    })
    const text = JSON.stringify(record)
    expect(text).not.toContain('Aa1!secretvalue')
    expect(text).not.toContain('runneradmin')
    expect(text).toContain('<redacted>')
  })
  it('truncates a long summary', () => {
    const record = makeRecord({
      id: 'defender',
      status: 'PASS',
      summary: 'x'.repeat(1000),
      forbidden: []
    })
    expect(record.summary.length).toBeLessThanOrEqual(400)
  })
})

describe('scrubValue', () => {
  it('leaves numbers, booleans and null alone', () => {
    expect(scrubValue({ a: 1, b: true, c: null }, ['abcd'])).toEqual({
      a: 1,
      b: true,
      c: null
    })
  })
})

describe('runCheck', () => {
  it('writes the record the body returns', async () => {
    const dir = tmp()
    const record = await runCheck('long-paths', dir, async () => ({
      status: STATUS.PASS,
      summary: 'fine'
    }))
    expect(record.status).toBe('PASS')
    expect(JSON.parse(readFileSync(recordPath(dir, 'long-paths'), 'utf8')).summary).toBe('fine')
  })
  it('turns a crash into a FAIL record that names only the error class and code', async () => {
    const dir = tmp()
    const record = await runCheck('defender', dir, async () => {
      const error = new Error('Command failed: net user Someone Aa1!password /add') as Error & { code?: string }
      error.code = 'EPERM'
      throw error
    })
    expect(record.status).toBe('FAIL')
    expect(JSON.stringify(record)).not.toContain('password')
    expect(record.summary).toContain('Error:EPERM')
  })
})

describe('errorCode', () => {
  it('never includes the message', () => {
    expect(errorCode(Object.assign(new TypeError('secret text'), { code: 'ENOENT' }))).toBe('TypeError:ENOENT')
    expect(errorCode(null)).toBe('unknown')
  })
})

describe('assembleReport', () => {
  const pass = (id: string) => makeRecord({ id, status: 'PASS', summary: 'ok', forbidden: [] })
  const facts = runnerFacts({
    env: {
      ImageOS: 'win25',
      ImageVersion: '20261020.1',
      GITHUB_RUN_ID: '9',
      GITHUB_SHA: 'abc'
    },
    osRelease: '10.0.26100',
    osVersion: 'Windows Server 2025 Datacenter',
    osArch: 'x64',
    nodeVersion: 'v22.22.3'
  })

  it('reports a missing record as FAIL, never as a pass', () => {
    const report = assembleReport({
      records: [pass('build-install')],
      facts,
      installerSha256: 'a'.repeat(64)
    })
    expect(report.checks).toHaveLength(CHECK_IDS.length)
    expect(report.checks.find((c: { id: string }) => c.id === 'tls-inspection').status).toBe('FAIL')
    expect(report.overall).toBe('FAIL')
    expect(gateExitCode(report)).toBe(1)
  })
  it('is BLOCKED, and passes the gate, when only blocked rows remain', () => {
    const records = CHECK_IDS.map((id: string) =>
      id === 'writable-server-folder' ? makeRecord({ id, status: 'BLOCKED', summary: 'x', forbidden: [] }) : pass(id)
    )
    const report = assembleReport({
      records,
      facts,
      installerSha256: 'b'.repeat(64)
    })
    expect(report.overall).toBe('BLOCKED')
    expect(report.totals).toEqual({ PASS: 7, FAIL: 0, BLOCKED: 1 })
    expect(gateExitCode(report)).toBe(0)
  })
  it('carries the runner facts, the installer hash and what a hosted VM cannot prove', () => {
    const report = assembleReport({
      records: CHECK_IDS.map(pass),
      facts,
      installerSha256: 'c'.repeat(64)
    })
    expect(report.overall).toBe('PASS')
    expect(report.runner).toMatchObject({
      runnerImageVersion: '20261020.1',
      windowsBuild: '10.0.26100'
    })
    expect(report.installerSha256).toBe('c'.repeat(64))
    expect(report.notCovered).toEqual(NOT_COVERED)
    expect(NOT_COVERED.join(' ')).toMatch(/Entra/)
    expect(NOT_COVERED.join(' ')).toMatch(/signed/)
  })
  it('reads records back from disk and renders a summary table', async () => {
    const dir = tmp()
    await runCheck('defender', dir, async () => ({
      status: STATUS.PASS,
      summary: 'ok | pipe'
    }))
    const records = readRecords(dir)
    expect(records.map((r: { id: string }) => r.id)).toEqual(['defender'])
    const report = assembleReport({ records, facts, installerSha256: null })
    const markdown = summaryMarkdown(report)
    expect(markdown).toContain('| defender | PASS | ok / pipe |')
    expect(markdown).toContain('Not covered by a hosted VM')
  })
})

describe('windows 11 arm64 leg', () => {
  const win11Facts = runnerFacts({
    env: { ACC_LEG: 'win11-arm64', ImageOS: 'win11' },
    osRelease: '10.0.26100',
    osVersion: 'Windows 11 Enterprise',
    osArch: 'arm64',
    nodeVersion: 'v22.22.3',
    osCaption: 'Microsoft Windows 11 Enterprise',
    productType: 1
  })
  it('defaults to the server leg unless ACC_LEG says win11-arm64', () => {
    expect(legFromEnv({})).toBe(LEG.SERVER_X64)
    expect(legFromEnv({ ACC_LEG: 'bogus' })).toBe(LEG.SERVER_X64)
    expect(legFromEnv({ ACC_LEG: 'win11-arm64' })).toBe(LEG.WIN11_ARM64)
  })
  it('records the x64 app under emulation on an arm64 host', () => {
    expect(win11Facts).toMatchObject({
      leg: 'win11-arm64',
      arch: 'arm64',
      appUnderTest: { arch: 'x64', emulated: true }
    })
  })
  it('claims the client SKU covered, and a native arm64 build missing, only on the win11 leg', () => {
    expect(notCoveredFor(LEG.SERVER_X64)).toEqual(NOT_COVERED)
    const win11 = notCoveredFor(LEG.WIN11_ARM64, win11Facts).join('\n')
    expect(win11).not.toMatch(/windows-11-client-sku/)
    expect(win11).toMatch(/native-arm64-build/)
    expect(win11).toMatch(/Entra/)
    const report = assembleReport({
      records: CHECK_IDS.map((id: string) => makeRecord({ id, status: 'PASS', summary: 'ok', forbidden: [] })),
      facts: win11Facts,
      installerSha256: 'd'.repeat(64)
    })
    expect(report.notCovered).toEqual(notCoveredFor(LEG.WIN11_ARM64, win11Facts))
    expect(report.covered).toEqual([
      expect.objectContaining({
        id: 'windows-11-client-sku',
        status: 'PASS',
        evidence: expect.objectContaining({ productType: 1, osCaption: 'Microsoft Windows 11 Enterprise' })
      })
    ])
  })
  it('keeps the client SKU not covered when the OS facts do not prove it', () => {
    const unproven = runnerFacts({ env: { ACC_LEG: 'win11-arm64' }, osRelease: '10.0.26100', osArch: 'arm64' })
    expect(notCoveredFor(LEG.WIN11_ARM64, unproven).join('\n')).toMatch(/windows-11-client-sku/)
    expect(coveredFor(unproven)).toEqual([])
    const server = runnerFacts({ env: {}, osCaption: 'Microsoft Windows Server 2025 Datacenter', productType: 3 })
    expect(isWindows11Client(server)).toBe(false)
    expect(notCoveredFor(LEG.WIN11_ARM64, server).join('\n')).toMatch(/windows-11-client-sku/)
  })
  it('says a downloaded Setup was sha-verified, and still fails without a sha', () => {
    expect(installerShaPart('e'.repeat(64), 'job1-artifact')).toMatchObject({
      status: 'PASS',
      summary: expect.stringMatching(/downloaded/)
    })
    expect(installerShaPart('e'.repeat(64), undefined).summary).toMatch(/built unsigned/)
    expect(installerShaPart('', 'job1-artifact').status).toBe('FAIL')
  })
})

describe('generatePassword', () => {
  it('meets Windows complexity and is not repeated', () => {
    const a = generatePassword()
    expect(a).toMatch(/[A-Z]/)
    expect(a).toMatch(/[a-z]/)
    expect(a).toMatch(/[0-9]/)
    expect(a).toMatch(/[^A-Za-z0-9]/)
    expect(a.length).toBeGreaterThanOrEqual(14)
    expect(generatePassword()).not.toBe(a)
  })
})

describe('isLaunchBlocking', () => {
  it('treats logon refusals as the runner limit', () => {
    expect(isLaunchBlocking(1326)).toBe(true)
    expect(isLaunchBlocking(1385)).toBe(true)
    expect(isLaunchBlocking(2)).toBe(false)
  })
})
