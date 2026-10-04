#!/usr/bin/env node
/**
 * M2-0561 packaged ledger rollout. GitHub-hosted macOS CI only (D-28).
 *
 * node scripts/qa/ledger-rollout.mjs --candidate-app <installed .app> --rollback-app <installed .app>
 *   --candidate-sha256 <verified DMG sha256> --rollback-sha256 <verified DMG sha256>
 *   --candidate-commit <candidate provenance commit> --candidate-version <packaged version>
 *   --report <report.json>
 *
 * Caller contract: install the promotable mac candidate selected by its DMG sha256 into a fresh job
 * directory. Independently download v1.9.6-unsigned and SHA256SUMS from the release feed, verify with
 * verify-sha256sums.mjs BEFORE installing it into another fresh directory, and record BOTH artifact
 * hashes plus candidate provenance in lane.json. The supplied hashes identify those verified installs;
 * this harness does not download/install artifacts or establish installer-to-app provenance.
 * The candidate lane verifies the reviewed selector source file at that exact provenance commit before
 * installation. Its hash survives a squash merge; the source commit records independent review identity.
 *
 * M2-0205 supplies a profile-scoped mode setting and one content-free mode audit event per launch.
 * The independently reviewed source commit and file hash are pinned below. Candidates missing those
 * exact selector bytes fail closed. There is no CLI flag for an arbitrary event or contract file.
 * runPackaged's verifiedSelectorContract is a trusted internal integration/test seam, not a verifier
 * of caller-authored event names. It must come from that source review; identity association, installed
 * selector/event bytes, and the actual per-launch audit record are additional checks, not replacements.
 *
 * One throwaway profile: candidate legacy -> expand -> switch -> published 1.9.6. Before expand and
 * switch, add a saved unacknowledged extraction, never mutate either ledger. Read all entries/hashes
 * in-process and export only booleans, counts, durations and fixed cause codes. No profile, filename,
 * artifact hash, account name, audit payload or meeting content reaches the report or log.
 * Exit 0 PASS, 1 FAIL (proven wrong state), 2 PRECONDITION (unproven/blocked measurement).
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MAX_INGEST_ATTEMPTS, SEED_EXTRACTION, sourceObservation } from './ex-suite.mjs'
import { isInside, listProcesses, ownedProcesses, survivors } from './owned-processes.mjs'

const QUIT_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'quit-app.mjs')
export const MODES = Object.freeze(['legacy', 'expand', 'switch', 'rollback'])
export const ARTIFACT_CONTRACT = Object.freeze({
  variant: 'mac', bundleId: 'com.mantu.asktoto', packageName: 'asktoto',
  rollbackTag: 'v1.9.6-unsigned', rollbackVersion: '1.9.6'
})
/** @typedef {{ sourceCommit: string | null, sourceSha256: string | null, sourcePath: string, settingsFile: string, setting: string, modes: readonly string[], audit: { event: string, modeField: string } | null, candidateCommit?: string, candidateSha256?: string }} SelectorContract */
/** @type {Readonly<SelectorContract>} */
export const REVIEWED_SELECTOR = Object.freeze({
  // Independent Codex review: PASS, required changes none, at this exact M2-0205 source commit.
  sourceCommit: '4b802065dc930046c8901319b4c9d3897f307bb6',
  sourceSha256: 'd43e6040d3c0cbb1b5a3377fb5efe584ac5abb1b557632e3e4103741898d624d',
  sourcePath: 'src/main/infra/storage/ingest-ledger.ts',
  settingsFile: 'settings.json',
  setting: 'ingestLedgerMode',
  modes: Object.freeze(['legacy', 'expand', 'switch']),
  audit: Object.freeze({ event: 'brain.ingest_ledger.mode', modeField: 'mode' })
})
/** Private synthetic source identities; never copy these into the public report. */
export const SOURCES = Object.freeze({
  completed: 'completed.md', exhausted: 'exhausted.md', legacy: 'legacy-unacked.md',
  expand: 'expand-unacked.md', switch: 'switch-unacked.md'
})
export const LAUNCH_TIMEOUT_MS = 180_000
export const LEDGER_QUIET_MS = 5_000
export const QUIT_TIMEOUT_MS = 30_000
export const OWNED_EXIT_TIMEOUT_MS = 15_000
const PROBE_TIMEOUT_MS = 5_000
const PROMPT_TIMEOUT_MS = 5_000
const POLL_MS = 500
export const RUN_BUDGET_MS = 4 * (LAUNCH_TIMEOUT_MS + QUIT_TIMEOUT_MS + OWNED_EXIT_TIMEOUT_MS + 2 * PROBE_TIMEOUT_MS + PROMPT_TIMEOUT_MS + 3 * POLL_MS) + 20_000

const PRECONDITIONS = new Set([
  'ci-only', 'mac-only', 'runner-temp-unavailable', 'selector-mode-audit-unavailable',
  'selector-source-unreviewed',
  'selector-contract-mismatch', 'selector-candidate-identity-mismatch', 'candidate-input-invalid',
  'app-bundle-unavailable', 'app-executable-unavailable', 'app-resources-unavailable',
  'selector-missing-in-packaged-bytes', 'selector-audit-missing-in-packaged-bytes',
  'install-root-in-use', 'isolated-install-required', 'prompt-monitor-unavailable',
  'prompt-visible-before-launch', 'input-invalid'
])
const FAILURES = new Set(['harness-error', 'artifact-identity-mismatch', 'cleanup-failed'])
class Precondition extends Error {
  constructor(code) { super(PRECONDITIONS.has(code) ? code : 'input-invalid') }
}
class Failure extends Error {
  constructor(code) { super(FAILURES.has(code) ? code : 'harness-error') }
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const canonical = (value) => JSON.stringify(value, (_key, child) => child && typeof child === 'object' && !Array.isArray(child)
  ? Object.fromEntries(Object.keys(child).sort().map((key) => [key, child[key]])) : child)
// Only profiles this harness created have a restore snapshot. Immutable JSON stays in memory and never
// enters the public report; the app may normally encrypt its on-disk settings between launches.
const syntheticSettings = new WeakMap()
const count = (ledger) => ledger?.readable ? Object.keys(ledger.entries ?? {}).length : 0
const unchanged = (expected, actual) => !!expected && !!actual && Object.entries(expected).every(([key, entry]) => canonical(entry) === canonical(actual[key]))
const acknowledged = (ledger, key) => ledger?.readable === true && ledger.entries?.[key]?.ok === true
const written = (before, after) => !!before && after?.readable === true && after.sha256 !== null && before.sha256 !== after.sha256

/**
 * Pure verdict over in-process snapshots. `seeded` and every boot's before/after contain
 * { legacy, userData, quarantineCount, userDataLedgerCount }; a ledger is
 * { exists, readable, sha256, entries }.
 * Boot observation booleans come from audit, CDP, native prompt census and the own-quit path.
 * No raw snapshot is returned. A concrete wrong state outranks a missing observation.
 */
export function evaluateRollout(evidence) {
  const failures = (evidence.failures ?? []).map((code) => FAILURES.has(code) ? code : 'harness-error')
  const preconditions = (evidence.preconditions ?? []).map((code) => PRECONDITIONS.has(code) ? code : 'input-invalid')
  const launches = []
  const boots = evidence.boots ?? []
  const initial = evidence.seeded
  const seededEntries = initial?.legacy?.entries
  let previous = initial
  let expandEntries = null
  if (initial && (!initial.legacy?.readable || !acknowledged(initial.legacy, SOURCES.completed) || initial.legacy.entries?.[SOURCES.exhausted]?.exhausted !== true || initial.userData?.exists || initial.quarantineCount !== 0 || initial.userDataLedgerCount !== 0)) {
    failures.push('initial-ledger-state-invalid')
  }
  if (!initial && boots.length) preconditions.push('initial-ledger-unobserved')
  if (boots.length !== MODES.length && (initial || boots.length || preconditions.length === 0)) preconditions.push('launch-sequence-incomplete')

  boots.forEach((boot, i) => {
    // The expected position supplies every report label: input strings cannot leak into the report.
    const mode = MODES[i] ?? 'unexpected'
    const fail = (code) => failures.push(`${mode}:${code}`)
    const blocked = (code) => preconditions.push(`${mode}:${code}`)
    if (boot.mode !== mode) fail('launch-order-invalid')
    const before = boot.before
    const after = boot.after
    if (!after) { blocked('ledger-snapshot-unobserved'); return }
    const activeBefore = mode === 'switch' ? before?.userData : before?.legacy
    const activeAfter = mode === 'switch' ? after.userData : after.legacy
    const ledgerWriteObserved = written(activeBefore, activeAfter)
    const seededEntriesUnchanged = unchanged(seededEntries, after.legacy?.entries)
    const priorEntriesUnchanged = unchanged(activeBefore?.entries, activeAfter?.entries)
    const expandEntriesUnchanged = expandEntries ? unchanged(expandEntries, after.legacy?.entries) : null
    const legacySha256Unchanged = !!before?.legacy?.sha256 && before.legacy.sha256 === after.legacy?.sha256
    const newEntryAcknowledged = mode === 'rollback' ? null : acknowledged(activeAfter, SOURCES[mode])
    const entriesMatch = after.legacy?.readable && after.userData?.readable
      ? canonical(after.legacy.entries) === canonical(after.userData.entries) : false

    if (!before || (previous && (before.legacy?.sha256 !== previous.legacy?.sha256 || before.userData?.sha256 !== previous.userData?.sha256 || before.quarantineCount !== previous.quarantineCount || before.userDataLedgerCount !== previous.userDataLedgerCount))) fail('baseline-discontinuity')
    if (after.legacy?.exists !== true) fail('legacy-file-missing')
    else if (after.legacy.readable !== true) fail('legacy-file-unreadable')
    if (after.quarantineCount !== 0) fail('index-quarantined')
    if (after.legacy?.readable && !seededEntriesUnchanged) fail('seeded-entries-changed')
    if (activeAfter?.readable && !priorEntriesUnchanged) fail('prior-entries-changed')
    if (boot.harnessError) fail('harness-error')
    if (boot.modelWorkObserved) fail('model-work-observed')
    if (mode !== 'rollback') {
      if (boot.modeAuditConflict) fail('selector-mode-audit-conflict')
      if (!boot.modeAuditObserved) blocked('selector-mode-audit-unobserved')
      if (!ledgerWriteObserved) blocked('no-observed-ledger-write')
      else if (!newEntryAcknowledged) fail('active-new-entry-missing')
    }
    if (!boot.ready) blocked('renderer-unobserved')
    if (!boot.profileMatched) blocked('seeded-profile-unobserved')
    if (!boot.settingsMatched) blocked('keyless-settings-unobserved')
    if (!boot.readObserved) blocked('ledger-read-unobserved')
    if (boot.promptObserved) blocked('permission-or-keychain-prompt')
    if (!boot.promptMonitorAvailable) blocked('prompt-monitor-unavailable')
    if (!boot.quitRequested || !boot.quitClean) blocked('own-quit-unobserved')

    if (!Number.isInteger(after.userDataLedgerCount)) blocked('ledger-location-unobserved')
    if (mode === 'legacy' && (after.userData?.exists || after.userDataLedgerCount > 0)) fail('unexpected-userdata-ledger')
    if (mode === 'expand' && ledgerWriteObserved) {
      if (!after.userData?.exists) fail('userdata-file-missing')
      else if (!after.userData.readable) fail('userdata-file-unreadable')
      if (!acknowledged(after.userData, SOURCES.expand)) fail('userdata-new-entry-missing')
      if (!unchanged(seededEntries, after.userData?.entries)) fail('userdata-seeded-entries-changed')
      if (!entriesMatch) fail('entries-differ')
      if (Number.isInteger(after.userDataLedgerCount) && after.userDataLedgerCount !== 1) fail('userdata-ledger-location-mismatch')
    }
    if (mode === 'switch') {
      if (!legacySha256Unchanged) fail('legacy-sha256-changed')
      if (after.legacy?.entries?.[SOURCES.switch] !== undefined) fail('legacy-gained-switch-entry')
      if (after.userData?.exists !== true) fail('userdata-file-missing')
      else if (!after.userData.readable) fail('userdata-file-unreadable')
      if (expandEntries && !unchanged(expandEntries, after.userData?.entries)) fail('userdata-expand-entries-changed')
      if (expandEntriesUnchanged === false) fail('expand-entries-changed')
      if (Number.isInteger(after.userDataLedgerCount) && after.userDataLedgerCount !== 1) fail('userdata-ledger-location-mismatch')
    }
    if (mode === 'rollback' && expandEntriesUnchanged !== true) fail('expand-entries-changed')

    launches.push({
      mode, modeAuditObserved: mode === 'rollback' ? null : boot.modeAuditObserved === true,
      modeAuditConflict: mode === 'rollback' ? null : boot.modeAuditConflict === true,
      ledgerWriteObserved, legacyFilePresent: after.legacy?.exists === true,
      legacyReadable: after.legacy?.readable === true, userDataFilePresent: after.userData?.exists === true,
      userDataReadable: after.userData?.readable === true, legacyEntryCount: count(after.legacy),
      userDataEntryCount: count(after.userData), quarantineCount: Number.isInteger(after.quarantineCount) ? after.quarantineCount : null,
      userDataLedgerCount: Number.isInteger(after.userDataLedgerCount) ? after.userDataLedgerCount : null,
      seededEntriesUnchanged, priorEntriesUnchanged, expandEntriesUnchanged, newEntryAcknowledged,
      entriesMatch: mode === 'expand' ? entriesMatch : null, legacySha256Unchanged,
      ready: boot.ready === true, profileMatched: boot.profileMatched === true,
      settingsMatched: boot.settingsMatched === true, readObserved: boot.readObserved === true,
      promptObserved: boot.promptObserved === true, promptMonitorAvailable: boot.promptMonitorAvailable === true,
      modelWorkObserved: boot.modelWorkObserved === true, quitRequested: boot.quitRequested === true,
      quitClean: boot.quitClean === true,
      timings: Object.fromEntries(['readyMs', 'modeAuditMs', 'writeMs', 'durationMs', 'quitMs'].map((key) => [key, Number.isFinite(boot.timings?.[key]) && boot.timings[key] >= 0 ? boot.timings[key] : null]))
    })
    if (mode === 'expand' && after.legacy?.readable) expandEntries = after.legacy.entries
    previous = after
  })
  const result = failures.length ? 'FAIL' : preconditions.length ? 'PRECONDITION' : 'PASS'
  return { result, exitCode: result === 'PASS' ? 0 : result === 'FAIL' ? 1 : 2, failures: [...new Set(failures)], preconditions: [...new Set(preconditions)], launches }
}

/** The audit shape must be source-reviewed by the owner; production has no caller-controlled override. */
export function selectorProblem(contract, identity) {
  if (!contract?.audit) return 'selector-mode-audit-unavailable'
  if (!/^[a-f0-9]{40}$/.test(contract.sourceCommit ?? '') || !/^[a-f0-9]{64}$/.test(contract.sourceSha256 ?? '')) return 'selector-source-unreviewed'
  if (contract.sourceCommit !== REVIEWED_SELECTOR.sourceCommit || contract.sourceSha256 !== REVIEWED_SELECTOR.sourceSha256 || contract.sourcePath !== REVIEWED_SELECTOR.sourcePath || contract.settingsFile !== REVIEWED_SELECTOR.settingsFile || contract.setting !== REVIEWED_SELECTOR.setting || canonical(contract.modes) !== canonical(REVIEWED_SELECTOR.modes) || canonical(contract.audit) !== canonical(REVIEWED_SELECTOR.audit)) return 'selector-contract-mismatch'
  if (!/^[a-f0-9]{40}$/.test(identity.candidateCommit ?? '') || !/^[a-f0-9]{64}$/.test(identity.candidateSha256 ?? '') || contract.candidateCommit !== identity.candidateCommit || contract.candidateSha256 !== identity.candidateSha256) return 'selector-candidate-identity-mismatch'
  return null
}

/** Candidate source is read at provenance.commit by the workflow token, never from an unbound checkout.
 * @param {string | Buffer} sourceBytes
 * @param {SelectorContract} contract */
export function selectorSourceProblem(sourceBytes, contract = REVIEWED_SELECTOR) {
  if (!/^[a-f0-9]{40}$/.test(contract?.sourceCommit ?? '') || !/^[a-f0-9]{64}$/.test(contract?.sourceSha256 ?? '')) return 'selector-source-unreviewed'
  return hash(sourceBytes) === contract.sourceSha256 ? null : 'selector-source-hash-mismatch'
}

export function selectorObservation(records, mode, contract) {
  const matches = contract?.audit ? records.filter((record) => record?.event === contract.audit.event) : []
  return {
    observed: matches.length === 1 && matches[0][contract.audit.modeField] === mode,
    conflict: matches.length > 1 || matches.some((record) => record[contract.audit.modeField] !== mode), count: matches.length
  }
}

/** Exact userDataIngestLedgerPath algorithm at the reviewed head; meetingsFolder is already resolved. */
export function userDataLedgerPath(profile, meetingsFolder) {
  return join(profile, 'brain', `index-${hash(meetingsFolder).slice(0, 16)}.json`)
}

function writeSource(meetingsFolder, file, ordinal, extraction) {
  writeFileSync(join(meetingsFolder, file), `---\ndate: 2026-01-${String(ordinal).padStart(2, '0')}\n---\nsynthetic rollout marker`, 'utf8')
  if (extraction) {
    const slug = file.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase()
    writeFileSync(join(meetingsFolder, '.brain', 'meetings', `${slug}.json`), JSON.stringify(SEED_EXTRACTION, null, 2), 'utf8')
  }
}

/** Mirrors the EX-suite's field order/observations and saved-extraction checkpoint, with no eligible model work. */
export function seedProfile(root, now = Date.now()) {
  const profile = join(root, 'profile')
  const meetingsFolder = join(root, 'meetings')
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  mkdirSync(join(meetingsFolder, '.brain', 'meetings'), { recursive: true, mode: 0o700 })
  writeSource(meetingsFolder, SOURCES.completed, 1, true)
  writeSource(meetingsFolder, SOURCES.exhausted, 2, false)
  writeSource(meetingsFolder, SOURCES.legacy, 3, true)
  const version = (file) => sourceObservation(statSync(join(meetingsFolder, file))).version
  const index = {
    ingested: {
      [SOURCES.completed]: { at: now, ok: true, sourceVersion: version(SOURCES.completed), attempts: 0 },
      [SOURCES.exhausted]: { at: now, ok: false, error: 'synthetic exhausted', sourceVersion: version(SOURCES.exhausted), attempts: MAX_INGEST_ATTEMPTS, retryAfter: now - 1, exhausted: true }
    }, backfillRequested: true
  }
  const legacyPath = join(meetingsFolder, '.brain', 'index.json')
  writeFileSync(legacyPath, JSON.stringify(index, null, 2), 'utf8')
  const settings = JSON.stringify({
    meetingsFolder, teamTranscriptFolders: [], encryptTranscripts: false,
    localLlm: { enabled: false, useFor: { suggest: false, summary: false, vision: false }, fallback: false },
    onboardingDone: true, onboardingDoneAt: now, recordingConsent: false,
    autoSuggest: false, instantSuggestions: false, screenAsk: false, meetingNotifications: false,
    autoSaveTranscripts: false, launchAtLogin: false
  }, null, 2)
  const seeded = Object.freeze({ profile, meetingsFolder, legacyPath, userDataPath: userDataLedgerPath(profile, meetingsFolder) })
  syntheticSettings.set(seeded, settings)
  restoreSyntheticSettings(seeded)
  return seeded
}

/** Deliberately writes only a transcript/checkpoint, so the next app launch must perform the ledger mutation. */
export function addUnackedSource(seeded, mode) {
  if (mode !== 'expand' && mode !== 'switch') throw new Precondition('input-invalid')
  writeSource(seeded.meetingsFolder, SOURCES[mode], mode === 'expand' ? 4 : 5, true)
}

/** Restore only the fresh profile's known synthetic settings. No decrypt, keystore access or ledger write. */
function restoreSyntheticSettings(seeded, mode = undefined) {
  const snapshot = syntheticSettings.get(seeded)
  if (typeof snapshot !== 'string') throw new Precondition('input-invalid')
  const settingsPath = join(seeded.profile, REVIEWED_SELECTOR.settingsFile)
  const settings = JSON.parse(snapshot)
  if (mode !== undefined) settings[REVIEWED_SELECTOR.setting] = mode
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2), { mode: 0o600 })
}

/** Set only the reviewed profile setting while no app is running; ledger state is never edited here. */
export function setProfileMode(seeded, mode) {
  if (!REVIEWED_SELECTOR.modes.includes(mode)) throw new Precondition('input-invalid')
  restoreSyntheticSettings(seeded, mode)
}

export function launchEnv(baseEnv, profile, mode) {
  const env = { ...baseEnv }
  for (const key of Object.keys(env)) {
    if (/(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key) || /^(?:ASKTOTO_|METIS_|AZURE_|ONEDRIVE)/i.test(key) || /^(?:ELECTRON_RUN_AS_NODE|NODE_OPTIONS)$/i.test(key)) delete env[key]
  }
  env.ASKTOTO_USERDATA = profile
  env.METIS_DISABLE_APPLE_FM = '1'
  return env
}

const CLI_FIELDS = Object.freeze({
  '--candidate-app': 'candidateApp', '--rollback-app': 'rollbackApp',
  '--candidate-sha256': 'candidateSha256', '--rollback-sha256': 'rollbackSha256',
  '--candidate-commit': 'candidateCommit', '--candidate-version': 'candidateVersion', '--report': 'reportPath'
})
export function parseArgs(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i += 2) {
    const field = CLI_FIELDS[argv[i]]
    if (!field || Object.hasOwn(options, field) || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Precondition('input-invalid')
    options[field] = argv[i + 1]
  }
  if (Object.values(CLI_FIELDS).some((field) => !options[field]) || inputProblem(options)) throw new Precondition('input-invalid')
  return options
}
function inputProblem(options) {
  return !/^[a-f0-9]{64}$/.test(options.candidateSha256 ?? '') || !/^[a-f0-9]{64}$/.test(options.rollbackSha256 ?? '') || !/^[a-f0-9]{40}$/.test(options.candidateCommit ?? '') || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(options.candidateVersion ?? '') || !options.candidateApp || !options.rollbackApp || !options.reportPath
}

// Installed-app driver. Imports never launch anything; only runPackaged/CLI enter this section.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function deadline(promise, timeoutMs) {
  let timer
  try { return await Promise.race([promise, new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Precondition('input-invalid')), timeoutMs) })]) }
  finally { clearTimeout(timer) }
}
async function waitFor(predicate, timeoutMs) {
  const stop = Date.now() + timeoutMs
  do { if (await predicate()) return true; await sleep(POLL_MS) } while (Date.now() < stop)
  return false
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
  })
}
function readAudit(profile) {
  try {
    return readFileSync(join(profile, 'logs', 'audit.log'), 'utf8').split('\n').flatMap((line) => {
      try { return line.trim() ? [JSON.parse(line)] : [] } catch { return [] }
    })
  } catch { return [] }
}
function readLedger(path) {
  if (!existsSync(path)) return { exists: false, readable: false, sha256: null, entries: null }
  try {
    const bytes = readFileSync(path)
    const raw = JSON.parse(bytes.toString('utf8'))
    const entries = raw?.ingested
    const readable = !!entries && typeof entries === 'object' && !Array.isArray(entries) && Object.values(entries).every((entry) => entry && typeof entry === 'object' && typeof entry.ok === 'boolean' && Number.isFinite(entry.at))
    return { exists: true, readable, sha256: hash(bytes), entries: readable ? entries : null }
  } catch { return { exists: true, readable: false, sha256: null, entries: null } }
}
function quarantineCount(dir) {
  if (!existsSync(dir)) return 0
  return readdirSync(dir).filter((name) => /^index(?:[-.].*)?\.corrupt[-.]/.test(name) || /^index\.corrupt[-.]/.test(name)).length
}
function readSnapshot(seeded) {
  const userDataFiles = existsSync(dirname(seeded.userDataPath)) ? readdirSync(dirname(seeded.userDataPath)) : []
  return {
    legacy: readLedger(seeded.legacyPath), userData: readLedger(seeded.userDataPath),
    quarantineCount: quarantineCount(dirname(seeded.legacyPath)) + quarantineCount(dirname(seeded.userDataPath)),
    userDataLedgerCount: userDataFiles.filter((name) => /^index.*\.json$/.test(name)).length
  }
}

async function inspectBundle(path, version, contract, runnerTemp) {
  if (!path.endsWith('.app') || !existsSync(path) || !statSync(path).isDirectory()) throw new Precondition('app-bundle-unavailable')
  const installRoot = realpathSync.native(path)
  if (![runnerTemp, realpathSync.native(tmpdir())].some((root) => isInside(root, installRoot, 'darwin'))) throw new Precondition('isolated-install-required')
  const plist = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(installRoot, 'Contents', 'Info.plist')], { encoding: 'utf8', timeout: 3_000, stdio: ['ignore', 'pipe', 'pipe'] })
  let info
  try { info = JSON.parse(plist.stdout) } catch { throw new Precondition('app-bundle-unavailable') }
  if (plist.status !== 0 || info.CFBundleIdentifier !== ARTIFACT_CONTRACT.bundleId || info.CFBundleShortVersionString !== version) throw new Failure('artifact-identity-mismatch')
  if (typeof info.CFBundleExecutable !== 'string' || info.CFBundleExecutable.includes('/') || info.CFBundleExecutable === '..') throw new Precondition('app-executable-unavailable')
  const executable = join(installRoot, 'Contents', 'MacOS', info.CFBundleExecutable)
  if (!existsSync(executable)) throw new Precondition('app-executable-unavailable')
  const archive = join(installRoot, 'Contents', 'Resources', 'app.asar')
  if (!existsSync(archive)) throw new Precondition('app-resources-unavailable')
  const asar = await import('@electron/asar')
  let packageJson, mainBytes
  try {
    packageJson = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'))
    if (typeof packageJson.main !== 'string' || posix.isAbsolute(packageJson.main) || packageJson.main.split('/').includes('..')) throw new Error()
    mainBytes = asar.extractFile(archive, packageJson.main)
  } catch { throw new Precondition('app-resources-unavailable') }
  if (packageJson.name !== ARTIFACT_CONTRACT.packageName || packageJson.version !== version) throw new Failure('artifact-identity-mismatch')
  if (!mainBytes.includes(Buffer.from('ASKTOTO_USERDATA'))) throw new Precondition('selector-missing-in-packaged-bytes')
  if (contract && !mainBytes.includes(Buffer.from(contract.setting))) throw new Precondition('selector-missing-in-packaged-bytes')
  if (contract && !mainBytes.includes(Buffer.from(contract.audit.event))) throw new Precondition('selector-audit-missing-in-packaged-bytes')
  if (ownedProcesses(listProcesses('darwin'), { mainPid: null, installRoot, platform: 'darwin' }).length) throw new Precondition('install-root-in-use')
  return { installRoot, executable, version }
}

// CoreGraphics window metadata does not request Accessibility/Automation or change TCC. Query only
// system prompt owners; do not query window titles or export window/process metadata. A denied or
// unavailable census is a PRECONDITION. CDP/write/read/quit timeouts also fail closed for blocked boots.
const NATIVE_PROMPT_QUERY = `ObjC.import('CoreGraphics');
const windows = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(1 | 16, 0));
const owners = ['SecurityAgent', 'UserNotificationCenter', 'CoreServicesUIAgent', 'tccd'];
JSON.stringify({blocked: windows.some(w => owners.includes(w.kCGWindowOwnerName))});`
function nativePrompt() {
  const result = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', NATIVE_PROMPT_QUERY], { encoding: 'utf8', timeout: PROMPT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.status !== 0) return null
  try { const value = JSON.parse(result.stdout); return typeof value.blocked === 'boolean' ? value.blocked : null } catch { return null }
}

export async function probeApp(port, seeded, snapshot, mode, contract) {
  const { chromium } = await import('playwright-core')
  let browser
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 2_000 })
    const expectedCompleted = Object.entries(snapshot.entries ?? {}).filter(([, entry]) => entry.ok).map(([key]) => key)
    // Match ingestFailureCounts/isPendingIngestRecord: pending checkpoints are not failures, and the
    // retrying and exhausted counts are disjoint. The synthetic seed has failed=0, exhausted=1.
    const unresolved = Object.values(snapshot.entries ?? {}).filter((entry) => !entry.ok && (entry.error || entry.exhausted || (entry.attempts ?? 0) !== 0))
    const expectedFailed = unresolved.filter((entry) => !entry.exhausted).length
    const expectedExhausted = unresolved.filter((entry) => entry.exhausted).length
    return await deadline((async () => {
      for (const context of browser.contexts()) for (const page of context.pages()) {
        try {
          const observed = await page.evaluate(async ({ folder, completedKeys, failedCount, exhaustedCount, modeSetting, activeMode }) => {
            if (!window.toto?.getSettings || !window.toto?.brainStatus) return null
            const settings = await window.toto.getSettings()
            if (settings.resolvedMeetingsFolder !== folder) return { profileMatched: false, settingsMatched: false, readObserved: false }
            const status = await window.toto.brainStatus()
            return {
              profileMatched: true,
              settingsMatched: settings.encryptTranscripts === false && settings.localLlm?.enabled === false && (settings.teamTranscriptFolders ?? []).length === 0 && (!modeSetting || settings[modeSetting] === activeMode),
              readObserved: !!status && !status.error && !status.indexUnavailable && Array.isArray(status.ingestedFiles) && completedKeys.every((key) => status.ingestedFiles.includes(key)) && status.meetings >= completedKeys.length && status.failed >= failedCount && status.exhausted >= exhaustedCount
            }
          }, { folder: seeded.meetingsFolder, completedKeys: expectedCompleted, failedCount: expectedFailed, exhaustedCount: expectedExhausted, modeSetting: mode === 'rollback' ? null : contract.setting, activeMode: mode })
          if (observed) return observed
        } catch { /* retry until the bounded launch deadline; never print IPC payloads/errors */ }
      }
      return null
    })(), PROBE_TIMEOUT_MS)
  } catch { /* a blocked renderer or prompt is not a pass */ }
  finally { if (browser) await deadline(browser.close(), PROBE_TIMEOUT_MS).catch(() => {}) }
  return null
}

const sameProcess = (a, b) => !!a && !!b && a.pid === b.pid && a.startedMs === b.startedMs
const processKey = (entry) => `${entry.pid}:${entry.startedMs}`

/**
 * Pure launch census. Pin the original main identity only while it has not exited and its executable
 * resides under this fresh install. Traverse descendants only when that exact identity is still in
 * the current table. Historical identities preserve reparented external descendants after main exits;
 * a reused PID can neither replace main nor introduce another process tree into the captured scope.
 */
export function observeLaunchProcesses(previous, table, { mainPid, mainExited, installRoot, platform = 'darwin' }) {
  const closed = previous?.mainExited === true || mainExited === true
  let main = previous?.main ?? null
  if (!main && !closed) {
    const original = table.find((entry) => entry.pid === mainPid && Number.isSafeInteger(entry.pid) && entry.pid > 0 && Number.isFinite(entry.startedMs) && entry.startedMs >= 0 && typeof entry.exe === 'string' && entry.exe.length > 0 && isInside(installRoot, entry.exe, platform))
    if (original) main = { pid: original.pid, startedMs: original.startedMs }
  }
  const originalMainPresent = !closed && main && table.some((entry) => sameProcess(entry, main))
  const current = ownedProcesses(table, { mainPid: originalMainPresent ? main.pid : null, installRoot, platform })
  const captured = new Map((previous?.captured ?? []).map((entry) => [processKey(entry), entry]))
  for (const entry of current) captured.set(processKey(entry), entry)
  const identities = [...captured.values()]
  return { main, mainExited: closed, captured: identities, owned: survivors(identities, table, { installRoot, platform }) }
}

/** Fresh identity check immediately before every signal; injectable census/signal keep fixtures synthetic. */
export function signalCapturedProcesses(readOwned, signal) {
  let requested = 0
  const selected = readOwned()
  for (const entry of selected) {
    const current = readOwned().find((candidate) => sameProcess(candidate, entry))
    if (!current) continue
    try { signal(current.pid, 'SIGKILL'); requested += 1 } catch { /* already gone */ }
  }
  return requested
}

function installedResidents(target) {
  return ownedProcesses(listProcesses('darwin'), { mainPid: null, installRoot: target.installRoot, platform: 'darwin' })
}
function launchOwnership(target, child, exit) {
  let scope = null
  const read = () => {
    scope = observeLaunchProcesses(scope, listProcesses('darwin'), {
      mainPid: child.pid, mainExited: exit.settled, installRoot: target.installRoot, platform: 'darwin'
    })
    return scope.owned
  }
  // Only captured identities and this fresh install's residents; no process groups or name matches.
  return { read, stop: () => signalCapturedProcesses(read, (pid, signal) => process.kill(pid, signal)) }
}
async function quitCleanly({ ownership, exit, port, env, seeded, mode }) {
  const started = Date.now()
  let quitRequested = false
  while (!exit.settled && Date.now() - started < QUIT_TIMEOUT_MS) {
    ownership.read()
    const result = spawnSync(process.execPath, [QUIT_SCRIPT], {
      env: { ...launchEnv(env, seeded.profile, mode), METIS_CDP: `http://127.0.0.1:${port}` },
      encoding: 'utf8', timeout: Math.max(1, QUIT_TIMEOUT_MS - (Date.now() - started)), stdio: ['ignore', 'pipe', 'pipe']
    })
    if (String(result.stdout ?? '').includes('quit requested')) { quitRequested = true; break }
    await sleep(POLL_MS)
  }
  await waitFor(() => exit.settled, Math.max(0, QUIT_TIMEOUT_MS - (Date.now() - started)))
  const exitedThroughQuit = quitRequested && exit.settled && exit.code === 0
  if (!exit.settled) ownership.stop()
  const empty = await waitFor(() => ownership.read().length === 0, OWNED_EXIT_TIMEOUT_MS)
  if (!empty) ownership.stop()
  return { quitRequested, quitClean: exitedThroughQuit && empty, quitMs: Date.now() - started }
}

async function runLaunch({ mode, target, seeded, env, contract }) {
  if (installedResidents(target).length) throw new Precondition('install-root-in-use')
  if (mode !== 'rollback') setProfileMode(seeded, mode)
  else restoreSyntheticSettings(seeded)
  const before = readSnapshot(seeded)
  const port = await freePort()
  const auditFrom = readAudit(seeded.profile).length
  const started = Date.now()
  const child = spawn(target.executable, [`--remote-debugging-port=${port}`], { env: launchEnv(env, seeded.profile, mode), stdio: 'ignore' })
  const exit = { settled: false, code: null }
  child.once('exit', (code) => Object.assign(exit, { settled: true, code }))
  child.once('error', () => Object.assign(exit, { settled: true }))
  const ownership = launchOwnership(target, child, exit)
  const boot = {
    mode, before, after: before, modeAuditObserved: false, modeAuditConflict: false,
    ready: false, profileMatched: false, settingsMatched: false, readObserved: false,
    promptObserved: false, promptMonitorAvailable: true, modelWorkObserved: false,
    quitRequested: false, quitClean: false, harnessError: false,
    timings: { readyMs: null, modeAuditMs: null, writeMs: null, durationMs: null, quitMs: null }
  }
  let lastStamp = `${before.legacy.sha256}:${before.userData.sha256}`
  let quietSince = started
  try {
    while (!exit.settled && Date.now() - started < LAUNCH_TIMEOUT_MS) {
      const processes = ownership.read()
      const prompt = nativePrompt()
      if (prompt === null) boot.promptMonitorAvailable = false
      if (prompt) boot.promptObserved = true
      const records = readAudit(seeded.profile).slice(auditFrom)
      const selector = selectorObservation(records, mode, contract)
      if (mode !== 'rollback') {
        boot.modeAuditObserved ||= selector.observed
        boot.modeAuditConflict ||= selector.conflict
        if (selector.observed) boot.timings.modeAuditMs ??= Date.now() - started
      }
      if (records.some((record) => record?.event === 'app.renderer.ready' && record.version === target.version)) {
        boot.ready = true
        boot.timings.readyMs ??= Date.now() - started
      }
      boot.modelWorkObserved ||= records.some((record) => record?.event === 'provider.request' || record?.event === 'local.runtime.start' || (record?.event === 'sidecar.spawn' && record.name === 'llama-server')) || processes.some((entry) => /llama-server/i.test(entry.role))
      const current = readSnapshot(seeded)
      boot.after = current
      const stamp = `${current.legacy.sha256}:${current.userData.sha256}`
      if (stamp !== lastStamp) { lastStamp = stamp; quietSince = Date.now() }
      const activeBefore = mode === 'switch' ? before.userData : before.legacy
      const activeAfter = mode === 'switch' ? current.userData : current.legacy
      const writeObserved = written(activeBefore, activeAfter)
      if (writeObserved && mode !== 'rollback') boot.timings.writeMs ??= Date.now() - started
      const checkpointReady = mode === 'rollback' || (writeObserved && acknowledged(activeAfter, SOURCES[mode]))
      if (boot.ready && checkpointReady && (mode === 'rollback' || boot.modeAuditObserved) && !boot.readObserved) {
        const observed = await probeApp(port, seeded, activeAfter, mode, contract)
        if (observed) Object.assign(boot, observed)
      }
      if (boot.promptObserved || !boot.promptMonitorAvailable || boot.modeAuditConflict || boot.modelWorkObserved || !current.legacy.exists || current.quarantineCount > 0) break
      if (boot.ready && checkpointReady && boot.readObserved && boot.profileMatched && boot.settingsMatched && (mode === 'rollback' || boot.modeAuditObserved) && Date.now() - quietSince >= LEDGER_QUIET_MS) break
      await sleep(POLL_MS)
    }
  } catch { boot.harnessError = true }
  finally {
    try {
      const quit = await quitCleanly({ ownership, exit, port, env, seeded, mode })
      boot.quitRequested = quit.quitRequested
      boot.quitClean = quit.quitClean
      boot.timings.quitMs = quit.quitMs
    } catch { boot.harnessError = true; ownership.stop() }
    if (!exit.settled) ownership.stop()
    boot.after = readSnapshot(seeded)
    const records = readAudit(seeded.profile).slice(auditFrom)
    if (mode !== 'rollback') {
      const selector = selectorObservation(records, mode, contract)
      boot.modeAuditObserved ||= selector.observed
      boot.modeAuditConflict ||= selector.conflict
    }
    boot.modelWorkObserved ||= records.some((record) => record?.event === 'provider.request' || record?.event === 'local.runtime.start' || (record?.event === 'sidecar.spawn' && record.name === 'llama-server'))
    boot.timings.durationMs = Date.now() - started
  }
  return boot
}

/**
 * Runs real packaged bytes. Only internal reviewed integration/tests may inject a selector contract.
 * `env` and `platform` are test seams; production CLI always uses the actual process environment.
 * Returns the same content-free schema-1 report it writes to options.reportPath.
 * @param {{ candidateApp: string, rollbackApp: string, candidateSha256: string, rollbackSha256: string, candidateCommit: string, candidateVersion: string, reportPath: string }} options
 * @param {{ verifiedSelectorContract?: SelectorContract, env?: Record<string, string | undefined>, platform?: string }} dependencies
 */
export async function runPackaged(options, { verifiedSelectorContract = undefined, env = process.env, platform = process.platform } = {}) {
  const evidence = { seeded: null, boots: [], failures: [], preconditions: [] }
  const contract = verifiedSelectorContract ?? { ...REVIEWED_SELECTOR, candidateCommit: options.candidateCommit, candidateSha256: options.candidateSha256 }
  let root = null
  try {
    if (env.CI !== 'true' || env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Precondition('ci-only')
    if (platform !== 'darwin') throw new Precondition('mac-only')
    if (inputProblem(options)) throw new Precondition('candidate-input-invalid')
    const problem = selectorProblem(contract, options)
    if (problem) throw new Precondition(problem)
    if (!env.RUNNER_TEMP || !existsSync(env.RUNNER_TEMP) || !statSync(env.RUNNER_TEMP).isDirectory()) throw new Precondition('runner-temp-unavailable')
    const runnerTemp = realpathSync.native(env.RUNNER_TEMP)
    const candidate = await inspectBundle(options.candidateApp, options.candidateVersion, contract, runnerTemp)
    const rollback = await inspectBundle(options.rollbackApp, ARTIFACT_CONTRACT.rollbackVersion, null, runnerTemp)
    if (candidate.installRoot === rollback.installRoot) throw new Precondition('isolated-install-required')
    const prompt = nativePrompt()
    if (prompt === null) throw new Precondition('prompt-monitor-unavailable')
    if (prompt) throw new Precondition('prompt-visible-before-launch')
    root = mkdtempSync(join(runnerTemp, 'metis-ledger-rollout-'))
    const seeded = seedProfile(root)
    evidence.seeded = readSnapshot(seeded)
    for (const mode of MODES) {
      if (mode === 'expand' || mode === 'switch') addUnackedSource(seeded, mode)
      evidence.boots.push(await runLaunch({ mode, target: mode === 'rollback' ? rollback : candidate, seeded, env, contract }))
      const partial = evaluateRollout(evidence)
      if (partial.failures.length || partial.preconditions.some((code) => code !== 'launch-sequence-incomplete')) break
    }
  } catch (error) {
    if (error instanceof Precondition) evidence.preconditions.push(error.message)
    else evidence.failures.push(error instanceof Failure ? error.message : 'harness-error')
  } finally {
    if (root) {
      try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
      catch { evidence.failures.push('cleanup-failed') }
    }
  }
  const report = { schema: 1, ticket: 'M2-0561', mode: 'packaged', runBudgetMs: RUN_BUDGET_MS, ...evaluateRollout(evidence) }
  mkdirSync(dirname(options.reportPath), { recursive: true })
  writeFileSync(options.reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  return report
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const report = await runPackaged(parseArgs(process.argv.slice(2)))
    console.log(`ledger-rollout: ${report.result}`)
    if (report.exitCode) console.error([...report.failures, ...report.preconditions].join('; '))
    process.exitCode = report.exitCode
  } catch (error) {
    // Neither argv nor exception messages are safe to print. Codes are fixed above.
    console.error(error instanceof Precondition ? error.message : 'harness-error')
    process.exitCode = error instanceof Precondition ? 2 : 1
  }
}
