import './log-path'
import log from 'electron-log'
import { chromiumProfilePath } from './lifecycle/profile-path'
import type { ContractAuditEventName } from '@shared/contracts/audit-event'
import { app } from 'electron'
import { EOL, tmpdir } from 'node:os'
import { join, dirname, basename, extname } from 'node:path'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, rm, stat } from 'node:fs/promises'
import { existsSync, readFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { BackgroundLines } from './infra/storage/background-lines'
import { diskIsSlow, onceDiskAnswers, runWaitingRecords } from './infra/storage/disk-answers'
import { ensureLogDir } from './infra/storage/log-dir'
import {
  isObservabilityEvent,
  projectEvent,
  type ObservabilityDetail,
  type ObservabilityEvent
} from './infra/observability/projection'

// Only the installed app owns a user profile. electron-log resolves its own file path, and outside an
// Electron main process it silently falls back to NodeExternalApi, whose log directory is
// `<appData>/<package.json name>/logs` — byte for byte the directory the installed app writes to. So a
// vitest worker (or any node script) that imported a main module appended into the real user's
// %APPDATA%/asktoto/logs/main.log, the file support reads to diagnose a field crash. `process.type` is
// electron-log's OWN main/node discriminator (its src/index.js), so reusing it here cannot disagree with
// which path resolver it picked. Anything that is not the app logs to a scratch directory instead.
const isAppMainProcess = process.type === 'browser' && typeof app?.getPath === 'function'

/** Where log files go when this code is NOT the installed app's main process (tests, node scripts). */
const nonAppLogDir = join(tmpdir(), 'asktoto-nonapp-logs')
const isolatedRoot = process.env.ASKTOTO_USERDATA?.trim() ?? ''
const isolatedLogDir = isolatedRoot ? chromiumProfilePath(join(isolatedRoot, 'logs')) : ''

if (isolatedLogDir) {
  log.transports.file.resolvePathFn = (): string => withLogDir(join(isolatedLogDir, 'main.log'))
} else if (!isAppMainProcess) {
  log.transports.file.resolvePathFn = (): string => withLogDir(join(nonAppLogDir, 'main.log'))
} else {
  log.transports.file.resolvePathFn = (): string =>
    withLogDir(chromiumProfilePath(join(app.getPath('logs'), 'main.log')))
}

/**
 * electron-log creates a log folder once per path and then trusts it. If the profile's logs folder is absent at
 * write time (first run on a fresh ASKTOTO_USERDATA, or removed while the app runs), every later append fails
 * with ENOENT and the diagnostics, including the audit trail, are lost. Resolve to a path whose folder exists.
 */
function withLogDir(file: string): string {
  try {
    ensureLogDir(dirname(file))
  } catch {
    /* logging is best-effort: electron-log reports the write failure itself */
  }
  return file
}

let initialized = false

/**
 * Route main-process logs to a rotated file (production logs were previously discarded). Best-effort —
 * logging must never throw into app code. Call once, early in app startup.
 */
export function initLogging(): void {
  if (initialized) return
  initialized = true
  try {
    log.transports.file.level = 'info'
    log.transports.file.maxSize = 5 * 1024 * 1024 // 5MB; electron-log rotates the file to *.old past this
    log.transports.file.writeOptions = { ...log.transports.file.writeOptions, mode: 0o600 }
    log.transports.console.level = process.env.NODE_ENV === 'development' ? 'silly' : false
  } catch {
    /* logging is best-effort */
  }
}

/** The shared main logger (file + dev console). Use for diagnostics + crash dumps. */
export const mainLog = log

/** The parts of electron-log's file object (src/node/transports/file/File.js) that its types leave out. */
type LogFile = { writeLine(line: string): void; increaseBytesWrittenCounter(text: string): void }

let background: { file: LogFile; writeNow: LogFile['writeLine']; lines: BackgroundLines; path: string } | null = null

/**
 * From here on a line of main.log never holds the main process: a disk that did not answer stopped the whole app at the
 * next line. Until then a line is on the disk when the call returns, because the last line before a failed start says
 * why. A native crash and a Windows sign-out can lose the lines of the last moment. Audit records have rules of their own
 * (auditLog).
 */
export function logInBackground(): void {
  if (background) return
  try {
    const live = log.transports.file.getFile()
    const { path } = live
    const file = live as unknown as LogFile
    const options = { mode: log.transports.file.writeOptions?.mode }
    const lines = new BackgroundLines(async (text) => {
      try {
        await appendFile(path, text, options)
      } catch {
        await mkdir(dirname(path), { recursive: true }) // removed while the app runs
        await appendFile(path, text, options)
      }
    })
    background = { file, writeNow: file.writeLine.bind(file), lines, path }
    file.writeLine = (line) => {
      lines.add(line + EOL)
      file.increaseBytesWrittenCounter(line + EOL) // electron-log rotates by it
    }
    log.transports.file.resolvePathFn = (): string => path // the folder is there: no look at every line
  } catch {
    /* the lines go on being written at once */
  }
}

/** The process ends: writes what still waits, and every later line at once again. */
export function finishLog(): void {
  if (!background) return
  const { file, writeNow, lines, path } = background
  background = null
  file.writeLine = writeNow
  try {
    ensureLogDir(dirname(path)) // it may have been removed while the app ran
  } catch {
    /* then nothing can be written there */
  }
  const rest = lines.take()
  if (rest) writeNow(rest.slice(0, -EOL.length)) // it adds the last line end itself
  runWaitingRecords()
}

/**
 * electron-log rotates `main.log` to main.old.log beside it once it passes `maxSize`. The rotated generation holds
 * the same kind of lines as the live file, so an erasure has to remove it too (G95 P-06). Null when the path is unknown.
 */
function rotatedMainLogFile(): string | null {
  try {
    const live = log.transports.file.getFile().path
    const ext = extname(live)
    return join(dirname(live), `${basename(live, ext)}.old${ext}`)
  } catch {
    return null
  }
}

/** True while a rotated main.old.log is still on disk: the data-rights eraser reports the log as present until it is gone. */
export async function mainLogRotatedPresent(): Promise<boolean> {
  const rotated = rotatedMainLogFile()
  if (rotated === null) return false
  try {
    await stat(rotated)
    return true
  } catch {
    return false
  }
}

/**
 * G82/G95: empties the diagnostic log for a data-rights erasure: the live `main.log` and the rotated main.old.log.
 * The audit log is a separate logger and stays.
 */
export async function clearMainLogFile(): Promise<void> {
  try {
    background?.lines.take() // nothing written before the erasure may arrive after it
    await background?.lines.settled()
    log.transports.file.getFile().clear()
  } catch {
    /* best effort: a log that cannot be emptied never throws into the caller */
  }
  try {
    const rotated = rotatedMainLogFile()
    if (rotated) await rm(rotated, { force: true })
  } catch {
    /* absent or locked: mainLogRotatedPresent() tells the eraser whether it is still there */
  }
}

// A separate, append-only AUDIT log for security-relevant events — one JSON object per line, its own
// rotated file (userData/logs/audit.log), kept distinct from the noisy diagnostic log.
const audit = log.create({ logId: 'audit' })

/** How many rotated audit generations to keep (`audit-<stamp>.log`), oldest pruned first. At the 5MB
 *  rotation size this bounds total retained history to ~100MB — a real compliance window, unlike the
 *  previous single `.old` generation (~10MB total, oldest half silently overwritten). Deliberately a
 *  constant, not a setting: retention of the security trail is the operator's policy (docs/AUDIT-LOG.md),
 *  not a per-user preference a compromised session could shrink. */
export const AUDIT_ARCHIVE_GENERATIONS = 20

const auditFilePath = (): string => {
  if (isolatedLogDir) return join(isolatedLogDir, 'audit.log')
  if (!isAppMainProcess) return join(nonAppLogDir, 'audit.log')
  return chromiumProfilePath(join(app.getPath('userData'), 'logs', 'audit.log'))
}

try {
  audit.transports.console.level = false
  audit.transports.file.level = 'info'
  audit.transports.file.maxSize = 5 * 1024 * 1024
  audit.transports.file.format = '{text}' // we format the whole line as JSON ourselves
  audit.transports.file.resolvePathFn = (): string => withLogDir(auditFilePath())
  audit.transports.file.writeOptions = { ...audit.transports.file.writeOptions, mode: 0o600 }
  // Generational archives instead of electron-log's single-`.old` overwrite: rotation renames the full
  // file to `audit-<epoch-ms>.log` beside it and prunes past AUDIT_ARCHIVE_GENERATIONS. The hash chain
  // below runs UNBROKEN across generations (seq/prev never reset on rotation), so the verifier walks the
  // archives in order and proves the whole retained window, not just the live file.
  audit.transports.file.archiveLogFn = (file): void => {
    try {
      const oldPath = file.toString()
      const dir = dirname(oldPath)
      renameSync(oldPath, join(dir, `audit-${Date.now()}.log`))
      const archives = readdirSync(dir)
        .filter((f) => /^audit-\d+\.log$/.test(f))
        .sort()
      for (const stale of archives.slice(0, Math.max(0, archives.length - AUDIT_ARCHIVE_GENERATIONS))) {
        unlinkSync(join(dir, stale))
      }
    } catch {
      /* rotation is best-effort; a failed rename falls back to appending past maxSize */
    }
  }
} catch {
  /* best-effort */
}

// --- Tamper evidence -------------------------------------------------------------------------------
// Every record carries `seq` (monotonic across the whole trail, never reset by rotation) and `prev`
// (hex SHA-256 of the previous record's exact line). Editing, deleting, or reordering any line breaks
// the chain at that point, and `node scripts/verify-audit-log.mjs <logs-dir>` finds the break. The
// chain tip is resumed from disk at startup — from the live file's last line, else the newest archive —
// so an app restart continues the chain instead of starting a parallel one. Records written by builds
// that predate the chain simply lack the fields; the verifier reports them as a legacy prefix.
const sha256 = (line: string): string => createHash('sha256').update(line, 'utf8').digest('hex')

let chainSeq = 0
let chainPrev = 'GENESIS'
let chainLoaded = false

function lastAuditLine(p: string): string | null {
  try {
    // electron-log writes CRLF on Windows — resume from the logical line, never with a trailing \r.
    const lines = readFileSync(p, 'utf8')
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter((l) => l.length > 0)
    return lines.length ? lines[lines.length - 1] : null
  } catch {
    return null
  }
}

function loadChainTip(): void {
  chainLoaded = true
  try {
    const live = auditFilePath()
    let tip = existsSync(live) ? lastAuditLine(live) : null
    if (tip === null) {
      const dir = dirname(live)
      const newest = existsSync(dir)
        ? readdirSync(dir)
            .filter((f) => /^audit-\d+\.log$/.test(f))
            .sort()
            .pop()
        : undefined
      if (newest) tip = lastAuditLine(join(dir, newest))
    }
    if (tip !== null) {
      const parsed = JSON.parse(tip) as { seq?: unknown }
      chainSeq = typeof parsed.seq === 'number' && Number.isFinite(parsed.seq) ? parsed.seq : 0
      chainPrev = sha256(tip)
    }
  } catch {
    // An unreadable/corrupt tip must never block auditing — the verifier will surface the discontinuity.
    chainSeq = 0
    chainPrev = 'GENESIS'
  }
}

// app.*, sidecar.*, history.* and reveal events are observability events: each needs an allowlist in
// infra/observability/projection.ts (tsc enforces it) and is written without an actor.
export type AuditEvent =
  | 'auth.signin'
  | 'auth.signout'
  | 'auth.expired'
  | 'teams.notice.posted'
  | 'teams.transcripts.pulled'
  | 'auth.refresh_failed'
  | 'auth.session_unreadable'
  | 'auth.denied'
  | 'auth.signin_failed'
  | 'dust.token.refreshed'
  | 'dust.setup.timeout'
  | 'dust.oauth.login'
  | 'key.set'
  | 'key.removed'
  // Metadata-only (G20): credential id, identifier-shaped scope and a closed refusal code, never a value or error text.
  | 'credential.read.denied'
  | 'credential.cleanup'
  | 'credential.account_switch'
  // Metadata-only (G82): store ids, counts and closed codes of an owner erasure or export, never a path or content.
  | 'data.erasure'
  | 'data.export'
  | 'memory.partition_adopted'
  | 'capture.screen'
  | 'capture.display_mismatch'
  | 'capture.blocked'
  | 'capture.revoked'
  | 'capture.dropped'
  | 'capture.failed'
  | 'capture.check'
  | 'transcript.saved'
  // Q14: the main-side Start path (activation, readiness, transition) as stage/outcome/reason codes only.
  | 'meeting.start'
  | 'writeup.span'
  | 'transcript.deleted'
  | 'transcript.renamed'
  | 'transcript.recap_edited'
  | 'transcript.recovered'
  | 'transcript.temp_swept'
  | 'transcript.debrief'
  | 'transcript.imported'
  // Speaker Intelligence (Phases A/B): a Teams-transcript name backfill actually resolved >=1 name.
  | 'transcript.speakers_backfilled'
  // Speaker Intelligence (P2): the auto-enrollment flywheel folded >=1 session cluster's buffered
  // embeddings into a permanent voiceprint under a Teams-VTT-resolved real name (see backfillSpeakerNames).
  | 'speaker.auto_enrolled'
  | 'brain.commitment.settled'
  | 'brain.deal.outcome'
  | 'brain.deal.decision'
  | 'brain.entity.renamed'
  | 'brain.entity.field_decision'
  | 'brain.entity.merged'
  | 'brain.entity.unmerged'
  | 'brain.entity.field_updated'
  | 'brain.entity.asr_correction_added'
  | 'brain.commitment.rejected'
  | 'brain.rebuild.aborted'
  | 'brain.corrections.lock_cleared'
  // M2-0003: index.json exists but cannot be used on this device this session (io / undecryptable /
  // unsupported / corrupt-kept), and a decoded-but-invalid index was set aside. Content-free: cause/
  // counts only, never a path, decode reason, or filename.
  | 'brain.index.unavailable'
  | 'brain.index.quarantined'
  | 'brain.index.preserved_restore'
  | 'brain.index.preserved_delete'
  // BRAIN-S1: a meeting's derived data was retracted from the brain. Reason, completeness and a count per store only.
  | 'brain.meeting_retracted'
  // Task MI-5: the markdown mirror (main/brain/publish.ts).
  | 'transcript.confidential_set'
  | 'brain.publish.consent'
  | 'brain.publish.disabled'
  | 'note.saved'
  | 'answer.feedback'
  | 'provider.request'
  | 'ask.instant'
  | 'ask.cache.hit'
  | 'ask.cache.store'
  | 'provider.failed'
  | 'provider.retry'
  | 'provider.failover'
  | 'provider.blocked'
  | 'net.proxy'
  // Managed egressAllowlist (net/egress-guard.ts): policy armed at boot, and each host it refused (once
  // per host per session, hostname only).
  | 'net.egress.policy'
  | 'net.egress.blocked'
  | 'settings.changed'
  | 'settings.profile_recovered'
  | 'graph.purged'
  | 'calendar.read'
  | 'asr.model.fetch_requested'
  // LS-2: the automatic on-device speech backup. Component id, byte counts, error kind and a short content-free cause only; never a path or URL.
  | 'speech.backup.started'
  | 'speech.backup.ready'
  | 'speech.backup.failed'
  | 'speech.backup.interrupted'
  | 'speech.backup.blocked'
  | 'speech.backup.disabled_by_user'
  // LS-2: a meeting continued on the on-device backup because cloud speech failed. Closed words only (from, to, phase, code); never text.
  | 'speech.route.fallback'
  | 'asr.model.removed'
  | 'asr.whisper_tier.install_started'
  | 'asr.whisper_tier.ready'
  | 'asr.whisper_tier.removed'
  | 'app.started'
  | 'app.renderer.ready'
  // FITO-185-U: live Act1 DOM probe summary (userData/logs/act1-dom.json).
  | 'app.act1.dom'
  | 'app.crash'
  // M2-0215: a handled boot-step failure; boot continues without that step's work.
  | 'app.error.boot_step'
  // M2-0215: a handled window-create failure; the next reveal retries creation.
  | 'app.error.window_create'
  // M2-0215: safe-start skipped brain resume after repeated early deaths.
  | 'app.error.early_death'
  // M2-0037/M2-0215: the automatic reload after render-process-gone itself failed to load; the overlay
  // is left as-is with no further automatic retry.
  | 'app.error.reload_failed'
  // M2-0006: the clean-shutdown marker — written at the end of will-quit, so the NEXT app.started can
  // report a real prevShutdown classification instead of no evidence at all (see boot-sentinel.ts).
  | 'app.shutdown.clean'
  // M2-0006: a 1s heartbeat timer fired at least 1s late (main-thread stall — see
  // infra/observability/stall-monitor.ts and its orchestrator run-observability.ts), plus its periodic
  // p99 summary.
  | 'app.stall'
  | 'app.stall.summary'
  // M2-0192: the out-of-process stall sampler (infra/observability/stall-sampler.ts). `sampled` names a
  // content-free bundle in userData/diagnostics/stalls/ by file name; `sample_failed` carries only a
  // reason ("sample" | "bundle" | "watcher") — double-quoted so audit-event-coverage.contract.test.ts's
  // single-quote scan for declared event names does not mistake them for members of this union.
  // bootId is the boot that stalled.
  | 'app.stall.sampled'
  | 'app.stall.sample_failed'
  // M2-0006: pairs app.unresponsive with how long the renderer stayed wedged before it recovered.
  | 'app.responsive'
  // A main-process, state-checked repair completed a renderer handoff after durable setup save.
  | 'app.recovery'
  // FITO-185-E: 15s MQA-175 callback closed the boot watch (finally), whether brain resume ran or threw.
  | 'app.boot.watch_cleared'
  // M2-0515: one native boot stage's own main-thread duration (tray stages, window construction and first show).
  | 'app.boot.stage'
  // M2-0518: the boot-work gate opened ({ reason: show | fallback | immediate, held }), so no held boot job is silent.
  | 'app.boot.work.released'
  // FITO-185-F: menu-bar Tray create succeeded/failed — hardprove AXExtrasMenuBar needs a diagnosable trail.
  | 'tray.created'
  | 'tray.failed'
  // The overlay renderer stopped answering Chromium (event loop wedged, not crashed). Logged so a stuck
  // island is diagnosable from the support bundle; the app does not reload or kill it on this signal.
  | 'app.unresponsive'
  // M2-0215: user-visible reveal attempt and outcome.
  | 'reveal'
  // M2-0215: long-lived local sidecar process started.
  | 'sidecar.spawn'
  // M2-0215: long-lived local sidecar process exited.
  | 'sidecar.exit'
  // M2-0028: a supervised sidecar launch fell back to direct spawn because the wrapper was unavailable.
  | 'sidecar.unsupervised'
  // M2-0215: History list request timing across renderer and main.
  | 'history.request'
  // M2-0032: a committed navigation a History request took part in (from === to is the toggle-race no-op).
  | 'history.transition'
  // M2-0037 (B3-RC2): render-process-gone's reload budget was exhausted (>=3 reloads within 60s with no
  // recovered 30s-alive window) — auto-reload stops and a recovery dialog is shown instead.
  | 'app.render_loop_halted'
  | 'meeting.detect.degraded'
  | 'recall.open'
  | 'recall.export' // user-initiated decrypted md copy of one meeting (recall:export-plain)
  // A cloud-placeholder probe could not classify a batch of meeting files, so they were treated as
  // cloud-only and not read. Once per failure streak; reason and file count only.
  | 'storage.dataless_probe_failed'
  // Generalized MCP push connections (BidStack CRM, Plane, ClickUp, …) — see main/mcp/mcpClient.ts.
  | 'mcp.connected'
  | 'mcp.disconnected'
  | 'mcp.push'
  | 'mcp.pipedream.app_connected'
  | 'mcp.pipedream.app_disconnected'
  // Historical OAuth handshake lines. Nothing writes them now. Old audit files still name them.
  | 'clickup.oauth.state_mismatch'
  | 'clickup.oauth.denied'
  | 'clickup.oauth.failed'
  | 'plane.oauth.state_mismatch'
  | 'plane.oauth.denied'
  | 'plane.oauth.failed'
  | 'dust.conversation'
  | 'brain.ingest'
  // Retention filter (S2, D8): per-meeting counts per category and skip reason codes, never content.
  | 'brain.retention_filtered'
  | 'brain.reclassified'
  | 'brain.reingested_after_unflag'
  | 'brain.recruiting_retracted'
  // S4: retention sweep and data-subject erasure receipts: counts and a short id hash, never content.
  | 'brain.retention_sweep'
  | 'brain.person_forgotten'
  | 'brain.analyse_past'
  | 'brain.backfill.start'
  // M2-0033: scheduler decisions (backfill scan counts, deferrals, maintenance window) — counts and enums only, never paths or names.
  | 'scheduler.job'
  // Wave 3 (main/brain/consolidate.ts): one batched extraction pass actually ran. Distinct from
  // 'brain.ingest' (per-meeting) — this is the per-PASS marker metrics.ts counts against the
  // maxPassesPerDay budget.
  | 'brain.consolidation'
  | 'brain.intelligence_index'
  | 'brain.intelligencePass.start'
  // A push held because its meeting is confidential, apart from 'mcp.push' (one attempt).
  | 'mcp.push.skipped_confidential'
  | 'local.runtime.start'
  | 'local.runtime.stop'
  | 'local.runtime.crash'
  | 'local.runtime.restart'
  | 'local.runtime.missing'
  | 'sidecar.reaped'
  | 'sidecar.reap.skipped'
  // M2-0028: content-free markers from the packaged HK-M proof (main/qa-hk-m.ts), written only when
  // METIS_HK_M_SCENARIO selects a row on an isolated QA profile.
  | 'hk-m.active-inference'
  | 'hk-m.registry-write'
  // M2-0460: a row's setup threw ({ row, error: <Error class name> }, never the message), and the advertised-RAM
  // floor was lifted during an HK-M row ({ modelId, advertisedGB, requiredGB, totalmemBytes }).
  | 'hk-m.setup-failed'
  | 'hk-m.ram-floor-override'
  // M2-0431: an overlay reveal parked within 2 s with no click or keypress (island/overlay-reveal-log.ts).
  // Projected to { visibleMs, zone, placement, layout } only (infra/observability/projection.ts).
  | 'overlay.flash'
  // M2-0494: the packaged QA build is feeding a WAV from its isolated profile as the microphone
  // (main/qa-capture-source.ts). { active: true } only — never the path or file name.
  | 'qa.capture.file_source'
  // V08: the packaged QA build's voice-actions hooks (main/qa-voice-hooks.ts). The chord FIFO source reports
  // a state (open, closed or refused) and an optional reason, and the recording desktop sink reports the action id,
  // outcome and args hash per dispatch. Never a path, an argument, a title or any speech.
  | 'qa.chord_fifo'
  | 'qa.desktop_action.dispatched'
  // M2-0482: the packaged, isolated-profile QA gate (qa-hk-m.ts qaHostFloorOverride) first lifted a RAM floor in this
  // process. Once per floor: { floor: "prewarm-available-ram" | "advertised-ram", hostTotalBytes, hostAvailableBytes }.
  | 'local.host-floor-override'
  | 'local.model.checksum_fail'
  // First-run weight download (local-model-download.ts). The weights are no longer bundled, so these
  // are the audit trail for the only network fetch installed code makes for model files.
  | 'local.model.download_start'
  | 'local.model.download_ok'
  | 'local.model.download_fail'
  | 'screen.preprocess.describe'
  // M2-0429: the background screen reader stopped retrying a failing capture (one line per failure streak).
  | 'screen.preprocess.suspended'
  // M2-0429: the user ran Repair, which resets only this app's Screen Recording entry ({ ok, exitCode }).
  | 'permission.repair'
  // One guided permissions flow: a right was asked for ({ kind, outcome }) or its self-test ran ({ kind, state }). No pixels, no audio.
  | 'permission.ask'
  | 'permission.test'
  // Support diagnosability: the user exported the log trail to a folder (metadata only — file count).
  | 'diagnostics.export'
  | 'feedback.send'
  | 'feedback.save'
  | 'llm.call'
  | 'time-saved.event'
  | 'outlook.draft'
  // Attack-shaped events. Metadata only: bucket/reason, never keys, serials, tokens, or transcripts.
  | 'security.rate_limited'
  | 'security.ipc_denied'
  // Operator seat license (METIS-OP-1) pairing and entitlement gating (PLAN.md P2.2b). jti only, never
  // the full token; 'operator.gate.blocked' carries the feature name only, never any request content.
  | 'operator.license.activated'
  | 'operator.license.cleared'
  // Zero-config reporting (O07/O10): enrolment applied or refused (origin, jti or reason only), the seat removed
  // by an administrator, and a per-user reporting opt-out ignored because only machine policy is honoured.
  | 'operator.enroll.applied'
  | 'operator.enroll.revoked'
  | 'operator.reporting.policy_ignored_user_scope'
  | 'operator.gate.blocked'
  // M2-0412: a fleet model policy fetched from the Operator failed schema validation or signature
  // verification (tampered in transit, or signed with a secret this device no longer holds) and was
  // rejected outright — the device keeps using its last known-good cached policy (or today's
  // defaults, if it never had one). Reason only, never the raw payload.
  | 'operator.model_policy.rejected'
  | 'operator.brain_policy.rejected'
  // WP07: confirmed desktop commands run as tasks. Action id and reason only, never request arguments.
  // Metadata-only: the meeting speech worker thread was disabled for this launch (circuit breaker or load failure).
  | 'meeting.speech.worker.degraded'
  // Metadata-only: the live meeting journal refused or lost a record (reason enum + count), never content.
  | 'meeting.journal.degraded'
  // Metadata-only: launch recovery, purge and retention of the live meeting journal (outcome enum + counts), never content.
  | 'meeting.journal.recovery'
  // Metadata-only: the temporary meeting audio (phase, enum reason, counts and bytes), never audio, text, a title or a path.
  | 'meeting.audio'
  // V02: one voice turn (phase and machine reason only, never speech, text, a title or a query).
  | 'voice.turn'
  // G22: one dictation turn (phase and machine reason only, never speech, text, an app name or a field).
  | 'dictation.turn'
  // G23: one dictation insertion attempt into another app (outcome enum, method, flags and a length; never text, a hash of it, an app or a field).
  | 'dictation.insert'
  // G26: the dictation memory (journal sweeps and refusals, recovery offers, dictionary changes). Phase, enum reason and counts only; never text, a term, a path or an id.
  | 'dictation.memory'
  // G48: the assistant store (proposed, created, replayed, updated, archived, migrated, refused). Phase, enum reason and counts only; never a name, instructions or an id.
  | 'assistant.store'
  // G56: the onboarding role interview and setup meter (saved, proposed, completed, discarded, setup-ended, refused). Phase, enum reason and counts only; never an answer, a name or instructions.
  | 'onboarding.interview'
  // G49: persisted conversations (opened, appended, replayed, linked, draft-saved, draft-expired, refused). Phase, enum reason and counts only; never a turn, a draft, an id, an assistant or a meeting file.
  | 'conversation.store'
  | 'conversation.workspace'
  // G51: the Home window (opened, focused, refused, rehomed, sender refused). Outcome and entry-point token only; never anything Home shows.
  | 'home.window'
  // G57: the user memory (a correction or delete of a remembered preference or project context). Action and outcome only; never text.
  | 'user.memory'
  | 'meeting.record'
  // V03: one voice action decision and its outcome (action id, class, source, status; never a title, query or words).
  | 'voice.action'
  | 'task.recovered'
  | 'task.effect_uncertain'
  | 'task.dispatch_denied'
  // G32: Stop invalidated desktop tasks. Counts only (queued, running, dropped steers); never an action argument.
  | 'task.stopped'
  // G40: the separate decision before Métis takes foreground control, and Escape giving it back. Action id and closed enums only.
  | 'task.focus_requested'
  | 'task.escape_release'
  // Metadata-only: the global voice hold chord watcher (V01). A kind and an event type, never a key or text.
  | 'voice.chord'
  // CAP-30: custom MCP. Closed words, ids, sizes and a duration only (src/main/features/custom-mcp/audit.ts); never
  // a secret, argument, URL or tool output. `connector.refused` is the shared executor's typed refusal line.
  | 'custom_mcp.call'
  | 'custom_mcp.registry'
  | 'connector.refused'
  // WP02 contract names (content-free by schema).
  | ContractAuditEventName

/** What an event may carry: an observability event only its allowlisted fields. */
export type AuditDetail<E extends AuditEvent> = E extends ObservabilityEvent
  ? ObservabilityDetail<E>
  : Record<string, unknown>
export type AuditSink = typeof auditLog

// Lazy actor resolver — set once by the main process so every audit record can carry a stable
// non-reversible id without logger.ts importing auth.ts (which would be circular: auth.ts already
// imports mainLog/auditLog from here). The resolver must not return a raw email address.
let actorResolver: (() => string | undefined) | null = null

/** Register how to resolve the current actor's identity for audit records. Call once at startup. */
export function setAuditActor(fn: () => string | undefined): void {
  actorResolver = fn
}

/** Chain and identity fields. A caller detail must not replace them. */
const ENVELOPE_OWNED = new Set(['ts', 'seq', 'prev', 'event', 'actor'])

/**
 * The records the app writes over and over while somebody works: reading History, AI calls, screen readings, the memory's
 * work in the background, the speaking key, its own start and stalls. Only these may wait for the disk. Every other name,
 * also one added later, is on the disk when the call returns: a forgotten name then costs time and never a record.
 */
const MAY_WAIT: ReadonlySet<AuditEvent> = new Set([
  'history.request',
  'history.transition',
  'provider.request',
  'provider.retry',
  'provider.failed',
  'provider.failover',
  'llm.call',
  'ask.instant',
  'ask.cache.hit',
  'ask.cache.store',
  'capture.screen',
  'screen.preprocess.describe',
  'scheduler.job',
  'brain.ingest',
  'brain.retention_filtered',
  'voice.chord',
  'app.boot.stage',
  'app.stall',
  'app.stall.sampled',
  'app.stall.sample_failed',
  'app.stall.summary'
])

/**
 * Append a structured audit record. NEVER pass secrets or message/transcript CONTENT — metadata only
 * (provider id, mode, outcome, byte counts, domain, event type). Best-effort; never throws.
 * The envelope owns ts, seq, prev, event and actor; a detail cannot replace those fields.
 *
 * The record is on the disk when the call returns, behind everything that happened before it. In the running app those in
 * MAY_WAIT ask the disk first, and so does every record while the disk hangs: a disk can stop for seconds at any moment,
 * and a write then stops the whole app with it. The record waits in memory, in order and with its own time, for one quick
 * answer (a few milliseconds on a healthy disk) or until the app ends.
 */
export function auditLog<E extends AuditEvent>(event: E, detail?: AuditDetail<E>): void {
  try {
    const observability = isObservabilityEvent(event)
    const rawDetail: Readonly<Record<string, unknown>> = detail ?? {}
    const fields = observability ? projectEvent(event, rawDetail) : rawDetail
    let actor: string | undefined
    if (!observability) {
      try {
        actor = actorResolver?.()
      } catch {
        /* a broken resolver must never block the audit write */
      }
    }
    const payload = Object.fromEntries(Object.entries(fields).filter(([key]) => !ENVELOPE_OWNED.has(key)))
    const ts = new Date().toISOString()
    const append = (): void => appendAuditRecord(ts, { event, ...(actor ? { actor } : {}), ...payload })
    if (background && (diskIsSlow() || MAY_WAIT.has(event))) {
      onceDiskAnswers(auditFilePath(), append)
      return
    }
    if (background) runWaitingRecords()
    append()
  } catch {
    /* never let auditing break the app */
  }
}

function appendAuditRecord(ts: string, record: Record<string, unknown>): void {
  try {
    if (!chainLoaded) loadChainTip()
    chainSeq += 1
    const line = JSON.stringify({ ts, seq: chainSeq, prev: chainPrev, ...record })
    // Advance the tip BEFORE handing the line to the transport: audit.info is synchronous here
    // (file transport sync:true), but the chain must stay correct even if a future transport buffers.
    chainPrev = sha256(line)
    audit.info(line)
  } catch {
    /* never let auditing break the app */
  }
}

/** Test seam: the current chain tip, so a behavioral test can prove continuity without parsing files. */
export function auditChainTip(): { seq: number; prev: string } {
  if (!chainLoaded) loadChainTip()
  return { seq: chainSeq, prev: chainPrev }
}

/** Where the audit trail lives for this process (userData/logs in the app, a scratch directory otherwise). */
export function auditLogPath(): string {
  return auditFilePath()
}
