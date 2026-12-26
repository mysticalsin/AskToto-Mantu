/**
 * Daily device-open scheduler for Mantu Intelligence OKF Self-Cleaning Organizer.
 * Runs automatically ONCE PER LOCAL CALENDAR DAY whenever the device is open (NO fixed clock time):
 * triggers after the boot quiet period, on OS wake/resume or unlock-screen, and on a lightweight hourly check
 * for devices left open across midnight. Never blocks startup; single-flight guarded. It runs only when the owner
 * turned on publishing (the folder is plain text), and never while a meeting is being listened to.
 */
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { powerMonitor } from 'electron'
import type { BrainRead } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { mainLog, auditLog } from '../logger'
import { whenMaintenanceWindowOpens } from '../infra/scheduler/maintenance'
import { BOOT_QUIET_PERIOD_MS } from '../infra/scheduler/policy'
import { okfGeneration, OkfInterrupted } from './okf-mirror'
import {
  loadOkfState,
  OKF_DIR_NAME,
  runOkfDailyOrganize,
  shouldRunDailyOkf,
  type OkfOrganizeReceipt
} from './okf-daily-organizer'

export interface OkfDailySchedulerDeps {
  getSettings: () => Settings
  requireAuth: () => boolean
  brainDir: (s: Settings) => string
  readBrainDashboard: (s: Settings) => Promise<BrainRead>
  isMeetingActive?: () => boolean
  now?: () => number
}

const NOT_ENABLED = 'Turn on "Publish meeting intelligence" in Settings to create the Second Brain folder.'
const IN_MEETING = 'Métis is listening. Try again after the meeting.'
const INTERRUPTED = 'Organizing stopped because Métis started listening or your meetings changed. Try again.'

let inFlight: Promise<{ ran: boolean; skipped?: 'already-ran-today'; receipt: OkfOrganizeReceipt | null }> | null = null
let stopSchedulerFn: (() => void) | null = null

export async function triggerOkfOrganize(
  deps: OkfDailySchedulerDeps,
  options: { force: boolean; reason: 'boot' | 'resume' | 'unlock' | 'daily-tick' | 'force-click' }
): Promise<{
  ok: boolean
  ran: boolean
  skipped?: 'already-ran-today' | 'empty' | 'signed-out' | 'not-enabled' | 'meeting'
  receipt: OkfOrganizeReceipt | null
  error?: string
}> {
  if (!deps.requireAuth()) {
    return {
      ok: false,
      ran: false,
      skipped: 'signed-out',
      receipt: null,
      error: 'Sign in with your Mantu account first.'
    }
  }
  if (!deps.getSettings().publishBrainPages) {
    return { ok: false, ran: false, skipped: 'not-enabled', receipt: null, error: NOT_ENABLED }
  }
  if (deps.isMeetingActive?.()) {
    return { ok: false, ran: false, skipped: 'meeting', receipt: null, error: IN_MEETING }
  }
  const nowMs = deps.now ? deps.now() : Date.now()
  const settings = deps.getSettings()
  const dir = deps.brainDir(settings)
  // Read before the single-flight check: nothing may be awaited between that check and `inFlight = run`.
  const state = options.force ? null : await loadOkfState(dir)
  if (state && !shouldRunDailyOkf(state, nowMs)) {
    return { ok: true, ran: false, skipped: 'already-ran-today', receipt: state.lastSummary }
  }
  if (inFlight) {
    try {
      const pending = await inFlight
      return { ok: true, ...pending }
    } catch {
      return { ok: false, ran: false, receipt: null, error: 'Organizer is already running.' }
    }
  }
  const run = (async () => {
    const since = okfGeneration()
    const brain = await deps.readBrainDashboard(settings)
    // A rebuild is still replaying: its brain is empty or partial, so the day stays open for a later tick.
    if (state && brain.index?.replayPending) return { ran: false, receipt: state.lastSummary }
    const hasExistingOkf = await access(join(dir, OKF_DIR_NAME)).then(
      () => true,
      () => false
    )
    // Only skip an empty brain when no OKF directory exists yet; if OKF pages were previously published,
    // still run organize so emptying the brain prunes stale managed pages cleanly.
    if (!options.force && !hasExistingOkf && (brain.meetings?.length ?? 0) === 0 && (brain.people?.length ?? 0) === 0) {
      return { ran: false, receipt: (await loadOkfState(dir)).lastSummary }
    }
    return runOkfDailyOrganize({
      brainDir: dir,
      brain,
      force: options.force,
      nowMs,
      since,
      shouldStop: () => !!deps.isMeetingActive?.() || !deps.getSettings().publishBrainPages
    })
  })()

  inFlight = run
  try {
    const result = await run
    if (result.ran && result.receipt) {
      auditLog('brain.okf.organize' as Parameters<typeof auditLog>[0], {
        reason: options.reason,
        forced: options.force,
        engine: result.receipt.engine,
        meetings: result.receipt.meetings,
        people: result.receipt.people,
        connections: result.receipt.connections,
        filesWritten: result.receipt.filesWritten,
        filesPruned: result.receipt.filesPruned,
        filesKept: result.receipt.filesKept ?? 0,
        filesSkipped: result.receipt.filesSkipped ?? 0,
        durationMs: result.receipt.durationMs
      })
    }
    return { ok: true, ...result }
  } catch (err) {
    // Not a failure: the day is not marked done, so the hourly check runs it again.
    if (err instanceof OkfInterrupted) return { ok: false, ran: false, receipt: null, error: INTERRUPTED }
    const msg = err instanceof Error ? err.message : 'Organizer failed.'
    mainLog.warn(`[okf] daily organize failed (${options.reason}): ${msg}`)
    return { ok: false, ran: false, receipt: null, error: 'Could not organize Second Brain. Try again.' }
  } finally {
    inFlight = null
  }
}

export function startOkfDailyScheduler(deps: OkfDailySchedulerDeps): () => void {
  stopOkfDailyScheduler()

  let stopped = false
  const kick = (reason: 'boot' | 'resume' | 'unlock' | 'daily-tick'): void => {
    void whenMaintenanceWindowOpens()
      .then(() => (stopped ? undefined : triggerOkfOrganize(deps, { force: false, reason })))
      .catch(() => undefined)
  }

  // Not while the app is still starting.
  const bootTimer = setTimeout(() => kick('boot'), BOOT_QUIET_PERIOD_MS)
  bootTimer.unref?.()

  // Lightweight hourly check handles laptops left awake across local midnight (0 work if already ran today).
  const hourlyTimer = setInterval(() => kick('daily-tick'), 60 * 60 * 1_000)
  hourlyTimer.unref?.()

  const onResume = (): void => kick('resume')
  const onUnlock = (): void => kick('unlock')
  let attachedPower = false
  try {
    if (powerMonitor && typeof powerMonitor.on === 'function') {
      powerMonitor.on('resume', onResume)
      powerMonitor.on('unlock-screen', onUnlock)
      attachedPower = true
    }
  } catch {
    /* non-fatal in headless tests */
  }

  stopSchedulerFn = () => {
    stopped = true
    clearTimeout(bootTimer)
    clearInterval(hourlyTimer)
    if (attachedPower) {
      try {
        powerMonitor.removeListener('resume', onResume)
        powerMonitor.removeListener('unlock-screen', onUnlock)
      } catch {
        /* ignore */
      }
    }
  }
  return stopSchedulerFn
}

export function stopOkfDailyScheduler(): void {
  stopSchedulerFn?.()
  stopSchedulerFn = null
}
