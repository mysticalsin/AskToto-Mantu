import { createCipheriv, createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ARTIFACT_CONTRACT,
  MODES,
  REVIEWED_SELECTOR,
  SOURCES,
  addUnackedSource,
  evaluateRollout,
  launchEnv,
  observeLaunchProcesses,
  parseArgs,
  probeApp,
  runPackaged,
  seedProfile,
  setProfileMode,
  selectorObservation,
  selectorProblem,
  selectorSourceProblem,
  signalCapturedProcesses,
  userDataLedgerPath
} from './ledger-rollout.mjs'

vi.mock('playwright-core', () => ({ chromium: { connectOverCDP: vi.fn() } }))

type Entry = Record<string, unknown>
type Ledger = { exists: boolean; readable: boolean; sha256: string | null; entries: Record<string, Entry> | null }
type Snapshot = { legacy: Ledger; userData: Ledger; quarantineCount: number; userDataLedgerCount: number }
type Boot = {
  mode: string
  before: Snapshot
  after: Snapshot
  modeAuditObserved: boolean
  modeAuditConflict: boolean
  ready: boolean
  profileMatched: boolean
  settingsMatched: boolean
  readObserved: boolean
  promptObserved: boolean
  promptMonitorAvailable: boolean
  modelWorkObserved: boolean
  quitRequested: boolean
  quitClean: boolean
  timings: { readyMs: number; modeAuditMs: number; writeMs: number; durationMs: number; quitMs: number }
}

const NOW = 1_780_000_000_000
const COMMIT = 'a'.repeat(40)
const SHA256 = 'b'.repeat(64)
const completed = { at: NOW, ok: true, sourceVersion: '100:32', attempts: 0 }
const exhausted = { at: NOW, ok: false, error: 'synthetic exhausted', sourceVersion: '101:32', attempts: 6, retryAfter: NOW - 1, exhausted: true }
const acknowledged = (n: number) => ({ at: NOW + n, ok: true, sourceVersion: `${101 + n}:32`, attempts: 0 })
const absent = (): Ledger => ({ exists: false, readable: false, sha256: null, entries: null })
const ledger = (entries: Record<string, Entry>): Ledger => ({
  exists: true,
  readable: true,
  sha256: createHash('sha256').update(JSON.stringify({ ingested: entries })).digest('hex'),
  entries: structuredClone(entries)
})
const snapshot = (legacyEntries: Record<string, Entry>, userDataEntries?: Record<string, Entry>): Snapshot => ({
  legacy: ledger(legacyEntries),
  userData: userDataEntries ? ledger(userDataEntries) : absent(),
  quarantineCount: 0,
  userDataLedgerCount: userDataEntries ? 1 : 0
})

/** Real record/hash fixtures: a wrong write is reflected in the bytes, rather than a verdict flag. */
function cleanFixture() {
  const seededEntries = { [SOURCES.completed]: completed, [SOURCES.exhausted]: exhausted }
  const legacyEntries = { ...seededEntries, [SOURCES.legacy]: acknowledged(1) }
  const expandEntries = { ...legacyEntries, [SOURCES.expand]: acknowledged(2) }
  const switchEntries = { ...expandEntries, [SOURCES.switch]: acknowledged(3) }
  const seeded = snapshot(seededEntries)
  const snapshots = [
    snapshot(legacyEntries),
    snapshot(expandEntries, expandEntries),
    snapshot(expandEntries, switchEntries),
    // Rollback may acknowledge the switch checkpoint too. Its ability to write is not required.
    snapshot(switchEntries, switchEntries)
  ]
  const boots: Boot[] = MODES.map((mode: string, i: number) => ({
    mode,
    before: structuredClone(i === 0 ? seeded : snapshots[i - 1]),
    after: structuredClone(snapshots[i]),
    modeAuditObserved: mode !== 'rollback',
    modeAuditConflict: false,
    ready: true,
    profileMatched: true,
    settingsMatched: true,
    readObserved: true,
    promptObserved: false,
    promptMonitorAvailable: true,
    modelWorkObserved: false,
    quitRequested: true,
    quitClean: true,
    timings: { readyMs: 100, modeAuditMs: 90, writeMs: 200, durationMs: 6_000, quitMs: 100 }
  }))
  return { seeded, boots, failures: [] as string[], preconditions: [] as string[] }
}

// Identity association is synthetic; the selector and audit shape remain the immutable reviewed ones.
const fixtureContract = () => ({
  ...REVIEWED_SELECTOR,
  candidateCommit: COMMIT,
  candidateSha256: SHA256
})

describe('evaluateRollout', () => {
  it('passes only the ordered legacy, expand, switch and rollback evidence', () => {
    const verdict = evaluateRollout(cleanFixture())
    expect(verdict.result).toBe('PASS')
    expect(verdict.exitCode).toBe(0)
    expect(verdict.failures).toEqual([])
    expect(verdict.preconditions).toEqual([])
    expect(verdict.launches.map((boot: { mode: string; legacyEntryCount: number; userDataEntryCount: number }) => [boot.mode, boot.legacyEntryCount, boot.userDataEntryCount])).toEqual([
      ['legacy', 3, 0], ['expand', 4, 4], ['switch', 4, 5], ['rollback', 5, 5]
    ])
    expect(verdict.launches[2].legacySha256Unchanged).toBe(true)
    expect(verdict.launches[3].expandEntriesUnchanged).toBe(true)
  })

  it('fails when a launch deletes the legacy file', () => {
    const evidence = cleanFixture()
    evidence.boots[2].after.legacy = absent()
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.exitCode).toBe(1)
    expect(verdict.failures).toContain('switch:legacy-file-missing')
  })

  it('fails if legacy creates a userData ledger at another filename', () => {
    const evidence = cleanFixture()
    evidence.boots[0].after.userDataLedgerCount = 1
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.failures).toContain('legacy:unexpected-userdata-ledger')
  })

  it('fails if 1.9.6 quarantines the legacy file, even if an index is recreated', () => {
    const evidence = cleanFixture()
    evidence.boots[3].after.quarantineCount = 1
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.failures).toContain('rollback:index-quarantined')
  })

  it('fails if switch still writes the legacy file', () => {
    const evidence = cleanFixture()
    evidence.boots[2].after.legacy = ledger(evidence.boots[2].after.userData.entries!)
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.failures).toContain('switch:legacy-sha256-changed')
    expect(verdict.failures).toContain('switch:legacy-gained-switch-entry')
  })

  it('fails when expand writes legacy but omits its new userData entry', () => {
    const evidence = cleanFixture()
    evidence.boots[1].after.userData = ledger(evidence.boots[0].after.legacy.entries!)
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.failures).toContain('expand:userdata-new-entry-missing')
    expect(verdict.failures).toContain('expand:entries-differ')
  })

  it('fails when expand drops the completed-unacked entry acknowledged by legacy', () => {
    const evidence = cleanFixture()
    const entries = structuredClone(evidence.boots[1].after.legacy.entries!)
    delete entries[SOURCES.legacy]
    evidence.boots[1].after = snapshot(entries, entries)
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.failures).toContain('expand:prior-entries-changed')
  })

  it('returns PRECONDITION when the packaged selector was not audited', () => {
    const evidence = cleanFixture()
    evidence.boots[1].modeAuditObserved = false
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('PRECONDITION')
    expect(verdict.exitCode).toBe(2)
    expect(verdict.preconditions).toContain('expand:selector-mode-audit-unobserved')
  })

  it('returns PRECONDITION when a candidate launch makes no observed write', () => {
    const evidence = cleanFixture()
    evidence.boots = [evidence.boots[0]]
    evidence.boots[0].after = structuredClone(evidence.seeded)
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('PRECONDITION')
    expect(verdict.failures).toEqual([])
    expect(verdict.preconditions).toContain('legacy:no-observed-ledger-write')
  })

  it('does not require rollback to write the ledger', () => {
    const evidence = cleanFixture()
    evidence.boots[3].after = structuredClone(evidence.boots[3].before)
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('PASS')
    expect(verdict.launches[3].ledgerWriteObserved).toBe(false)
  })

  it('fails when rollback changes any seeded or expand-merged record', () => {
    const evidence = cleanFixture()
    const entries = structuredClone(evidence.boots[3].after.legacy.entries!)
    entries[SOURCES.expand] = { ...entries[SOURCES.expand], attempts: 1 }
    evidence.boots[3].after.legacy = ledger(entries)
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.failures).toContain('rollback:expand-entries-changed')
  })

  it('rejects wrong-file writes even when there is no active-ledger write', () => {
    const evidence = cleanFixture()
    evidence.boots[2].after.legacy = ledger(evidence.boots[2].after.userData.entries!)
    evidence.boots[2].after.userData = structuredClone(evidence.boots[2].before.userData)
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.preconditions).toContain('switch:no-observed-ledger-write')
  })

  it.each(['promptObserved', 'promptMonitorAvailable', 'readObserved', 'quitClean'] as const)('cannot pass missing or blocked observation: %s', (field) => {
    const evidence = cleanFixture()
    evidence.boots[1][field] = field === 'promptObserved'
    expect(evaluateRollout(evidence).result).toBe('PRECONDITION')
  })

  it('rejects an incorrect audited mode and model work', () => {
    const evidence = cleanFixture()
    evidence.boots[1].modeAuditConflict = true
    evidence.boots[1].modelWorkObserved = true
    const verdict = evaluateRollout(evidence)
    expect(verdict.result).toBe('FAIL')
    expect(verdict.failures).toContain('expand:selector-mode-audit-conflict')
    expect(verdict.failures).toContain('expand:model-work-observed')
  })

  it('does not accept incomplete, reordered or discontinuous launches', () => {
    const incomplete = cleanFixture()
    incomplete.boots.pop()
    expect(evaluateRollout(incomplete).result).toBe('PRECONDITION')
    const reordered = cleanFixture()
    reordered.boots.reverse()
    expect(evaluateRollout(reordered).result).toBe('FAIL')
    const changedBetweenBoots = cleanFixture()
    changedBetweenBoots.boots[1].before.legacy = ledger({})
    expect(evaluateRollout(changedBetweenBoots).failures).toContain('expand:baseline-discontinuity')
  })

  it('projects only booleans, counts, timings and fixed cause codes', () => {
    const evidence = cleanFixture()
    evidence.boots[3].after.legacy.entries![SOURCES.completed].privateProbe = 'never-export-this-content'
    const text = JSON.stringify(evaluateRollout(evidence))
    expect(text).not.toContain('never-export-this-content')
    for (const name of Object.values(SOURCES)) expect(text).not.toContain(name)
    for (const boot of evidence.boots) expect(text).not.toContain(boot.after.legacy.sha256!)
    expect(evidence.boots[0].after.legacy.entries![SOURCES.completed]).toEqual(completed)
  })
})

describe('the reviewed selector boundary', () => {
  it('pins the reviewed profile selector source and refuses an absent mode audit contract', () => {
    expect(REVIEWED_SELECTOR.settingsFile).toBe('settings.json')
    expect(REVIEWED_SELECTOR.setting).toBe('ingestLedgerMode')
    expect(REVIEWED_SELECTOR.sourceCommit).toMatch(/^[a-f0-9]{40}$/)
    expect(REVIEWED_SELECTOR.sourceSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(REVIEWED_SELECTOR.sourcePath).toBe('src/main/infra/storage/ingest-ledger.ts')
    expect(REVIEWED_SELECTOR.audit).toEqual({ event: 'brain.ingest_ledger.mode', modeField: 'mode' })
    expect('env' in REVIEWED_SELECTOR).toBe(false)
    expect(selectorProblem({ ...fixtureContract(), audit: null }, { candidateCommit: COMMIT, candidateSha256: SHA256 })).toBe('selector-mode-audit-unavailable')
    expect(ARTIFACT_CONTRACT).toMatchObject({ variant: 'mac', bundleId: 'com.mantu.asktoto', rollbackTag: 'v1.9.6-unsigned', rollbackVersion: '1.9.6' })
  })

  it('requires the injected reviewed contract to bind to candidate commit and DMG hash', () => {
    const identity = { candidateCommit: COMMIT, candidateSha256: SHA256 }
    expect(selectorProblem(fixtureContract(), identity)).toBeNull()
    expect(selectorProblem({ ...fixtureContract(), candidateCommit: 'c'.repeat(40) }, identity)).toBe('selector-candidate-identity-mismatch')
    expect(selectorProblem({ ...fixtureContract(), candidateSha256: 'd'.repeat(64) }, identity)).toBe('selector-candidate-identity-mismatch')
    expect(selectorProblem({ ...fixtureContract(), setting: 'MADE_UP_SELECTOR' }, identity)).toBe('selector-contract-mismatch')
    expect(selectorProblem({ ...fixtureContract(), audit: { event: 'caller.invented.event', modeField: 'mode' } }, identity)).toBe('selector-contract-mismatch')
    expect(selectorProblem({ ...fixtureContract(), sourceCommit: null }, identity)).toBe('selector-source-unreviewed')
  })

  it('rejects candidate source drift from the independently reviewed selector bytes', () => {
    const bytes = Buffer.from('synthetic reviewed selector source')
    const contract = { ...REVIEWED_SELECTOR, sourceSha256: createHash('sha256').update(bytes).digest('hex') }
    expect(selectorSourceProblem(bytes, contract)).toBeNull()
    expect(selectorSourceProblem(Buffer.from('a later altered selector'), contract)).toBe('selector-source-hash-mismatch')
    expect(selectorSourceProblem(bytes, { ...contract, sourceCommit: null })).toBe('selector-source-unreviewed')
  })

  it('requires an actual matching record, detects another mode, and ignores unrelated events', () => {
    const contract = fixtureContract()
    expect(selectorObservation([{ event: 'brain.ingest_ledger.mode', mode: 'expand' }], 'expand', contract)).toEqual({ observed: true, conflict: false, count: 1 })
    expect(selectorObservation([{ event: 'brain.ingest_ledger.mode', mode: 'legacy' }], 'expand', contract)).toEqual({ observed: false, conflict: true, count: 1 })
    expect(selectorObservation([{ event: 'brain.ingest_ledger.mode', mode: 'expand' }, { event: 'brain.ingest_ledger.mode', mode: 'expand' }], 'expand', contract)).toEqual({ observed: false, conflict: true, count: 2 })
    expect(selectorObservation([{ event: 'app.renderer.ready', mode: 'expand' }], 'expand', contract)).toEqual({ observed: false, conflict: false, count: 0 })
  })

  it('has no CLI option for arbitrary audit events or selector contracts', () => {
    const args = ['--candidate-app', 'candidate.app', '--rollback-app', 'rollback.app', '--candidate-sha256', SHA256, '--rollback-sha256', 'c'.repeat(64), '--candidate-commit', COMMIT, '--candidate-version', '1.9.7', '--report', 'report.json']
    expect(parseArgs(args)).toMatchObject({ candidateApp: 'candidate.app', rollbackApp: 'rollback.app', candidateCommit: COMMIT, candidateVersion: '1.9.7', reportPath: 'report.json' })
    expect(() => parseArgs([...args, '--mode-audit-event', 'fixture.selector.mode'])).toThrow()
    expect(() => parseArgs([...args, '--selector-contract', 'fixture.json'])).toThrow()
    expect(() => parseArgs(args.filter((_, i) => i !== 2 && i !== 3))).toThrow()
  })
})

describe('launch process identity ownership', () => {
  const installRoot = '/runner-temp/candidate.app'
  const mainPid = 41
  const options = { mainPid, mainExited: false, installRoot, platform: 'darwin' }
  const entry = (pid: number, ppid: number, startedMs: number, exe: string | null) => ({ pid, ppid, startedMs, exe, role: 'synthetic' })
  const main = entry(mainPid, 1, 1_000, `${installRoot}/Contents/MacOS/candidate`)
  const child = entry(42, mainPid, 1_100, '/external/worker')
  const grandchild = entry(43, child.pid, 1_200, '/external/helper')
  const unrelated = entry(44, 1, 1_300, '/external/unrelated')
  const live = [main, child, grandchild, unrelated]
  const pids = (entries: Array<{ pid: number }>) => entries.map((process) => process.pid).sort((a, b) => a - b)

  it('pins the original main identity and captures its external descendants', () => {
    const scope = observeLaunchProcesses(null, live, options)
    expect(scope.main).toEqual({ pid: mainPid, startedMs: main.startedMs })
    expect(pids(scope.owned)).toEqual([41, 42, 43])
    expect(pids(scope.captured)).toEqual([41, 42, 43])
  })

  it.each([false, true])('never roots the reused main PID, even when exit notification is pending: exited=%s', (mainExited) => {
    const original = observeLaunchProcesses(null, live, options)
    const reusedMain = entry(mainPid, 1, 5_000, '/external/reused-pid')
    const alienChild = entry(51, mainPid, 5_100, '/external/alien-child')
    const orphan = { ...child, ppid: 1 }
    const scope = observeLaunchProcesses(original, [reusedMain, alienChild, orphan, grandchild], { ...options, mainExited })
    expect(scope.main).toEqual(original.main)
    expect(pids(scope.owned)).toEqual([42, 43])
    expect(pids(scope.captured)).not.toContain(51)
  })

  it('requires install-root residence for first capture and never accepts a first-seen PID after exit', () => {
    const outsideMain = { ...main, exe: '/external/reused-pid' }
    const refused = observeLaunchProcesses(null, [outsideMain, child], options)
    expect(refused.main).toBeNull()
    expect(refused.owned).toEqual([])
    const exited = observeLaunchProcesses(refused, [main, child], { ...options, mainExited: true })
    expect(exited.main).toBeNull()
    // The root resident itself remains independently owned; its external PID tree is never promoted.
    expect(pids(exited.owned)).toEqual([41])
    const later = observeLaunchProcesses(exited, [main, child], options)
    expect(later.main).toBeNull()
    expect(pids(later.owned)).toEqual([41])
  })

  it('keeps captured reparented external descendants in the quit-survivor census', () => {
    const original = observeLaunchProcesses(null, live, options)
    const orphans = [{ ...child, ppid: 1 }, { ...grandchild, ppid: 1 }, unrelated]
    const scope = observeLaunchProcesses(original, orphans, { ...options, mainExited: true })
    expect(pids(scope.owned)).toEqual([42, 43])
    expect(scope.owned.length === 0).toBe(false)
    const gone = observeLaunchProcesses(scope, [unrelated], { ...options, mainExited: true })
    expect(gone.owned).toEqual([])
  })

  it('excludes a reused descendant PID and its unrelated descendants', () => {
    const original = observeLaunchProcesses(null, live, options)
    const reusedChild = entry(child.pid, 1, 6_000, '/external/reused-worker')
    const alienChild = entry(52, child.pid, 6_100, '/external/alien-helper')
    const orphan = { ...grandchild, ppid: 1 }
    const scope = observeLaunchProcesses(original, [reusedChild, alienChild, orphan], { ...options, mainExited: true })
    expect(pids(scope.owned)).toEqual([43])
  })

  it('rechecks a fresh identity before every signal and still selects surviving original orphans', () => {
    let scope = observeLaunchProcesses(null, live, options)
    const orphanChild = { ...child, ppid: 1 }
    const orphanGrandchild = { ...grandchild, ppid: 1 }
    const rootResident = entry(60, 1, 4_000, `${installRoot}/Contents/Frameworks/helper`)
    const selected = [orphanChild, orphanGrandchild, rootResident, unrelated]
    // PID 42 is reused between initial selection and its signal. PID 60 is reused before its signal.
    const reusedChild = entry(child.pid, 1, 8_000, '/external/reused-worker')
    const reusedResident = entry(rootResident.pid, 1, 9_000, rootResident.exe)
    const tables = [
      selected,
      [reusedChild, orphanGrandchild, rootResident, unrelated],
      [reusedChild, orphanGrandchild, rootResident, unrelated],
      [reusedChild, reusedResident, unrelated]
    ]
    let reads = 0
    const signals: Array<[number, string]> = []
    const requested = signalCapturedProcesses(() => {
      scope = observeLaunchProcesses(scope, tables[reads++], { ...options, mainExited: true })
      return scope.owned
    }, (pid: number, signal: string) => { signals.push([pid, signal]) })
    expect(reads).toBe(4)
    expect(requested).toBe(1)
    expect(signals).toEqual([[43, 'SIGKILL']])
  })
})

describe('fresh profile and production precondition', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ledger-rollout-test-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('seeds completed/exhausted records and an unacknowledged saved extraction without keys or a model', () => {
    const seeded = seedProfile(root, NOW)
    const settings = JSON.parse(readFileSync(join(seeded.profile, 'settings.json'), 'utf8'))
    expect(settings).toMatchObject({ encryptTranscripts: false, meetingsFolder: seeded.meetingsFolder, teamTranscriptFolders: [], localLlm: { enabled: false, fallback: false }, onboardingDone: true })
    const index = JSON.parse(readFileSync(seeded.legacyPath, 'utf8'))
    expect(Object.keys(index.ingested).sort()).toEqual([SOURCES.completed, SOURCES.exhausted].sort())
    expect(index.ingested[SOURCES.exhausted]).toMatchObject({ ok: false, attempts: 6, exhausted: true })
    expect(index.ingested[SOURCES.completed]).toMatchObject({ ok: true, attempts: 0 })
    const stats = statSync(join(seeded.meetingsFolder, SOURCES.completed))
    expect(index.ingested[SOURCES.completed].sourceVersion).toBe(`${Math.round(stats.mtimeMs)}:${stats.size}`)
    expect(existsSync(join(seeded.meetingsFolder, '.brain', 'meetings', 'legacy-unacked-md.json'))).toBe(true)
    expect(existsSync(seeded.userDataPath)).toBe(false)
    expect(seeded.userDataPath).toBe(userDataLedgerPath(seeded.profile, seeded.meetingsFolder))
    const legacyBytes = readFileSync(seeded.legacyPath)
    addUnackedSource(seeded, 'expand')
    addUnackedSource(seeded, 'switch')
    expect(readFileSync(seeded.legacyPath)).toEqual(legacyBytes)
    expect(existsSync(join(seeded.meetingsFolder, '.brain', 'meetings', 'expand-unacked-md.json'))).toBe(true)
    expect(existsSync(join(seeded.meetingsFolder, '.brain', 'meetings', 'switch-unacked-md.json'))).toBe(true)
  })

  it('sets candidate mode through the profile only and leaves ledger bytes unchanged', () => {
    const seeded = seedProfile(root, NOW)
    const legacyBytes = readFileSync(seeded.legacyPath)
    for (const mode of ['legacy', 'expand', 'switch']) {
      setProfileMode(seeded, mode)
      expect(JSON.parse(readFileSync(join(seeded.profile, 'settings.json'), 'utf8'))).toMatchObject({ ingestLedgerMode: mode, encryptTranscripts: false })
      expect(readFileSync(seeded.legacyPath)).toEqual(legacyBytes)
      expect(existsSync(seeded.userDataPath)).toBe(false)
    }
    expect(() => setProfileMode(seeded, 'rollback')).toThrow()
    expect(() => setProfileMode(seeded, 'invented')).toThrow()
  })

  it.each(['ATKENC1', 'ATKENC2'])('restores only harness-owned synthetic settings after an encrypted %s startup write', (marker) => {
    const seeded = seedProfile(root, NOW)
    const settingsPath = join(seeded.profile, 'settings.json')
    const baselineSettings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    const legacyBytes = readFileSync(seeded.legacyPath)
    const key = Buffer.alloc(32, 0x31)
    const keyPath = join(seeded.profile, 'secret-key.bin')
    writeFileSync(keyPath, key)
    mkdirSync(join(seeded.profile, 'brain'), { recursive: true })
    const userDataBytes = Buffer.from(JSON.stringify({ ingested: { [SOURCES.completed]: completed } }))
    writeFileSync(seeded.userDataPath, userDataBytes)
    for (const mode of ['legacy', 'expand', 'switch']) {
      // ATKENC2 uses the real envelope layout from secrets.ts. ATKENC1 is opaque OS ciphertext;
      // neither needs decrypting to restore the harness's known synthetic, key-free settings.
      const cipher = createCipheriv('aes-256-gcm', key, Buffer.alloc(12, 0x42))
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ ...baselineSettings, ingestLedgerMode: 'legacy' })), cipher.final()])
      const encoded = marker === 'ATKENC2'
        ? Buffer.concat([Buffer.from('ATKENC2\n'), Buffer.alloc(12, 0x42), cipher.getAuthTag(), ciphertext])
        : Buffer.concat([Buffer.from('ATKENC1\n'), Buffer.from('opaque synthetic safeStorage ciphertext')])
      writeFileSync(settingsPath, encoded)
      expect(() => setProfileMode(seeded, mode)).not.toThrow()
      expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({ ...baselineSettings, ingestLedgerMode: mode })
      expect(readFileSync(keyPath)).toEqual(key)
      expect(readFileSync(seeded.legacyPath)).toEqual(legacyBytes)
      expect(readFileSync(seeded.userDataPath)).toEqual(userDataBytes)
    }
  })

  it('sets no ledger environment selector and clears keys and inherited QA hooks on rollback too', () => {
    const base = { PATH: '/bin', OPENAI_API_KEY: 'secret', GITHUB_TOKEN: 'secret', AZURE_CLIENT_ID: 'secret', ASKTOTO_LEDGER_USERDATA: 'switch', METIS_LEDGER_USERDATA: 'expand', ASKTOTO_FEATURE_LEDGER_USERDATA: 'expand', METIS_HK_M_SCENARIO: 'idle', ELECTRON_RUN_AS_NODE: '1' }
    expect(launchEnv(base, 'fresh-profile', 'expand')).toEqual({ PATH: '/bin', ASKTOTO_USERDATA: 'fresh-profile', METIS_DISABLE_APPLE_FM: '1' })
    expect(launchEnv(base, 'fresh-profile', 'rollback')).toEqual({ PATH: '/bin', ASKTOTO_USERDATA: 'fresh-profile', METIS_DISABLE_APPLE_FM: '1' })
  })

  it('writes an honest production PRECONDITION before reading app paths or making a profile', async () => {
    const reportPath = join(root, 'report.json')
    const report = await runPackaged({ candidateApp: '/unavailable/candidate.app', rollbackApp: '/unavailable/rollback.app', candidateSha256: SHA256, rollbackSha256: 'c'.repeat(64), candidateCommit: COMMIT, candidateVersion: '1.9.7', reportPath }, {
      verifiedSelectorContract: { ...fixtureContract(), audit: null }, platform: 'darwin', env: { CI: 'true', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_TEMP: root }
    })
    expect(report.result).toBe('PRECONDITION')
    expect(report.exitCode).toBe(2)
    expect(report.preconditions).toEqual(['selector-mode-audit-unavailable'])
    expect(report.launches).toEqual([])
    const written = readFileSync(reportPath, 'utf8')
    expect(written).not.toContain('/unavailable/')
    expect(written).not.toContain(SHA256)
  })
})

describe('the actual packaged status probe', () => {
  const folder = 'synthetic-meetings'
  const settings = {
    resolvedMeetingsFolder: folder, encryptTranscripts: false, localLlm: { enabled: false },
    teamTranscriptFolders: [], ingestLedgerMode: 'expand'
  }
  const status = (extra: Record<string, unknown> = {}) => ({
    meetings: 1, ingestedFiles: [SOURCES.completed], failed: 0, exhausted: 1, ...extra
  })
  const entries = { [SOURCES.completed]: completed, [SOURCES.exhausted]: exhausted }
  const invoke = async (inputEntries: Record<string, Entry>, brainStatus: Record<string, unknown>) => {
    vi.stubGlobal('window', { toto: { getSettings: async () => settings, brainStatus: async () => brainStatus } })
    // Invoke probeApp's real page.evaluate callback; only the transport is synthetic.
    const evaluate = vi.fn(async <T>(callback: (args: T) => unknown, args: T) => callback(args))
    const close = vi.fn(async () => {})
    const browser = { contexts: () => [{ pages: () => [{ evaluate }] }], close }
    vi.mocked(chromium.connectOverCDP).mockResolvedValue(browser as unknown as Browser)
    const observed = await probeApp(9222, { meetingsFolder: folder }, ledger(inputEntries), 'expand', REVIEWED_SELECTOR)
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    return observed
  }
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

  it('reads the real disjoint failed=0/exhausted=1 status for the seeded ledger', async () => {
    expect(await invoke(entries, status())).toEqual({ profileMatched: true, settingsMatched: true, readObserved: true })
  })

  it('keeps retrying failures, exhausted records and pending checkpoints separate', async () => {
    const mixed = {
      ...entries,
      retrying: { ok: false, attempts: 1, error: 'synthetic retry' },
      pending: { ok: false, attempts: 0 }
    }
    expect(await invoke(mixed, status({ failed: 1 }))).toMatchObject({ readObserved: true })
    expect(await invoke(mixed, status({ failed: 0 }))).toMatchObject({ readObserved: false })
    expect(await invoke({ ...entries, exhaustedAgain: { ...exhausted } }, status())).toMatchObject({ readObserved: false })
    expect(await invoke({ ...entries, exhaustedAgain: { ...exhausted } }, status({ exhausted: 2 }))).toMatchObject({ readObserved: true })
  })

  it('does not accept missing completed sources, an unreadable index or an error', async () => {
    expect(await invoke(entries, status({ ingestedFiles: [] }))).toMatchObject({ readObserved: false })
    expect(await invoke(entries, status({ indexUnavailable: true }))).toMatchObject({ readObserved: false })
    expect(await invoke(entries, status({ error: 'synthetic unavailable' }))).toMatchObject({ readObserved: false })
  })
})
